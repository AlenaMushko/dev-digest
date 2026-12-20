import { describe, it, expect, vi, afterEach } from 'vitest';
import { OctokitGitHubClient, GitHubArtifactError } from './octokit.js';

const repo = { owner: 'acme', name: 'widgets' };
const httpErr = (status: number, extra: object = {}) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra });

/** Replaces the private Octokit with a hand-written stub (no network). */
function client(stub: object) {
  const c = new OctokitGitHubClient('ghp_unit');
  (c as unknown as { octokit: object }).octokit = stub;
  return c;
}
afterEach(() => vi.unstubAllGlobals());

function gitStub(over: Record<string, unknown> = {}) {
  return {
    getRef: vi.fn(async ({ ref }: { ref: string }) => ({ data: { object: { sha: ref === 'heads/devdigest/ci' ? 'H1' : 'BASE' } } })),
    getCommit: vi.fn(async (_a: unknown) => ({ data: { tree: { sha: 'T0' } } })),
    createTree: vi.fn(async (_a: unknown) => ({ data: { sha: 'T1' } })),
    createCommit: vi.fn(async (_a: unknown) => ({ data: { sha: 'C1' } })),
    updateRef: vi.fn(async (_a: unknown) => ({})),
    createRef: vi.fn(async (_a: unknown) => ({})),
    ...over,
  };
}
const payload = { branch: 'devdigest/ci', base: 'main', expectedHead: 'H1', message: 'm', files: [{ path: 'a', contents: 'x' }], deletePaths: ['old'] };

describe('commitFilesFastForward (ID-1, AC-47)', () => {
  it('updates the branch with force:false, deletes in the same tree and creates exactly one commit', async () => {
    const git = gitStub();
    const r = await client({ rest: { git } }).commitFilesFastForward(repo, payload);
    expect(r).toEqual({ status: 'ok', sha: 'C1' });
    expect(git.createCommit).toHaveBeenCalledTimes(1);
    expect(git.createCommit.mock.calls[0]![0]).toMatchObject({ parents: ['H1'] });
    const tree = (git.createTree.mock.calls[0]![0] as { tree: { path: string; sha?: null }[] }).tree;
    expect(tree).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'old', sha: null })]));
    expect(git.updateRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'heads/devdigest/ci', force: false }));
    expect(git.createRef).not.toHaveBeenCalled();
  });

  it('returns branch_moved without writing when the head differs from the inspected one', async () => {
    const git = gitStub();
    const r = await client({ rest: { git } }).commitFilesFastForward(repo, { ...payload, expectedHead: 'OLD' });
    expect(r).toEqual({ status: 'branch_moved' });
    expect(git.createCommit).not.toHaveBeenCalled();
    expect(git.updateRef).not.toHaveBeenCalled();
  });

  it('maps a 422 non-fast-forward from updateRef to branch_moved', async () => {
    const git = gitStub({ updateRef: vi.fn(async (_a: unknown) => { throw httpErr(422); }) });
    expect(await client({ rest: { git } }).commitFilesFastForward(repo, payload)).toEqual({ status: 'branch_moved' });
  });

  it('creates the branch from the base head only when it is absent (expectedHead null)', async () => {
    const git = gitStub({ getRef: vi.fn(async ({ ref }: { ref: string }) => { if (ref === 'heads/devdigest/ci') throw httpErr(404); return { data: { object: { sha: 'BASE' } } }; }) });
    const r = await client({ rest: { git } }).commitFilesFastForward(repo, { ...payload, expectedHead: null });
    expect(r.status).toBe('ok');
    expect(git.createCommit.mock.calls[0]![0]).toMatchObject({ parents: ['BASE'] });
    expect(git.createRef).toHaveBeenCalledWith(expect.objectContaining({ ref: 'refs/heads/devdigest/ci' }));
    expect(git.updateRef).not.toHaveBeenCalled();
  });

  it('returns branch_exists when the branch appeared concurrently', async () => {
    const git = gitStub();
    expect(await client({ rest: { git } }).commitFilesFastForward(repo, { ...payload, expectedHead: null })).toEqual({ status: 'branch_exists' });
    const git2 = gitStub({ getRef: vi.fn(async ({ ref }: { ref: string }) => { if (ref === 'heads/devdigest/ci') throw httpErr(404); return { data: { object: { sha: 'B' } } }; }), createRef: vi.fn(async (_a: unknown) => { throw httpErr(422); }) });
    expect(await client({ rest: { git: git2 } }).commitFilesFastForward(repo, { ...payload, expectedHead: null })).toEqual({ status: 'branch_exists' });
  });

  it('never touches another ref and never force-updates (source guard)', async () => {
    const git = gitStub();
    await client({ rest: { git } }).commitFilesFastForward(repo, payload);
    for (const call of [...git.updateRef.mock.calls, ...git.createRef.mock.calls]) {
      expect(JSON.stringify(call[0])).not.toContain('heads/main');
      expect(call[0]).not.toMatchObject({ force: true });
    }
  });
});

describe('read helpers', () => {
  it('getBranchHead returns null on 404 and rethrows other errors', async () => {
    expect(await client({ rest: { git: { getRef: async () => { throw httpErr(404); } } } }).getBranchHead(repo, 'x')).toBeNull();
    await expect(client({ rest: { git: { getRef: async () => { throw httpErr(403); } } } }).getBranchHead(repo, 'x')).rejects.toMatchObject({ status: 403 });
  });

  it('getRepoSecretPresence maps 200 / 404 / other', async () => {
    const mk = (fn: () => Promise<unknown>) => client({ rest: { actions: { getRepoSecret: fn } } });
    expect(await mk(async () => ({})).getRepoSecretPresence(repo, 'K')).toBe('configured');
    expect(await mk(async () => { throw httpErr(404); }).getRepoSecretPresence(repo, 'K')).toBe('missing_404');
    expect(await mk(async () => { throw httpErr(403); }).getRepoSecretPresence(repo, 'K')).toBe('other');
  });

  it('getRepoAccess exposes owner type and permissions', async () => {
    const r = await client({ rest: { repos: { get: async () => ({ data: { full_name: 'acme/widgets', id: 5, default_branch: 'dev', owner: { type: 'Organization' }, permissions: { push: true } } }) } } }).getRepoAccess(repo);
    expect(r).toMatchObject({ id: 5, default_branch: 'dev', owner_type: 'Organization', permissions: { push: true, admin: false } });
  });

  it('listWorkflowRuns surfaces rate-limit headers and the run list', async () => {
    const res = { data: { total_count: 1, workflow_runs: [{ id: 1, created_at: 't', status: 'completed', conclusion: 'success', html_url: 'u', head_sha: 'h', run_attempt: 2, pull_requests: [{ number: 7 }] }] }, headers: { 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': '1800000000' } };
    const r = await client({ rest: { actions: { listWorkflowRuns: async () => res } } }).listWorkflowRuns(repo, { workflowFile: 'w.yml', createdFrom: '2026-01-01', page: 1 });
    expect(r.runs[0]).toMatchObject({ id: 1, run_attempt: 2, pr_number: 7 });
    expect(r.rateLimit).toEqual({ remaining: 4, reset_at: new Date(1800000000 * 1000).toISOString() });
  });

  it('listRunArtifacts asks for the per-attempt artifact name', async () => {
    const list = vi.fn(async (_a: unknown) => ({ data: { artifacts: [{ id: 3, name: 'devdigest-result-2', size_in_bytes: 10, expired: false }] } }));
    await client({ rest: { actions: { listWorkflowRunArtifacts: list } } }).listRunArtifacts(repo, 9, 2);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ run_id: 9, name: 'devdigest-result-2' }));
  });
});

describe('downloadArtifact (AC-103 cap)', () => {
  const redirect = { request: async () => ({ status: 302, headers: { location: 'https://blob.example/zip' } }) };
  const stream = (chunks: Uint8Array[]) => new Response(new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); } }), { status: 200 });

  it('returns the bytes when under the cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => stream([new Uint8Array([1, 2]), new Uint8Array([3])])));
    expect([...(await client(redirect).downloadArtifact(repo, 1, 10))]).toEqual([1, 2, 3]);
  });

  it('aborts reading as soon as the cap is exceeded and does not drain the body', async () => {
    let pulled = 0;
    const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(100)); if (pulled > 1000) c.close(); } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })));
    await expect(client(redirect).downloadArtifact(repo, 1, 250)).rejects.toMatchObject({ code: 'artifact_too_large' });
    expect(pulled).toBeLessThan(20);
  });

  it('maps 410 to artifact_expired', async () => {
    const c = client({ request: async () => { throw httpErr(410); } });
    await expect(c.downloadArtifact(repo, 1, 10)).rejects.toBeInstanceOf(GitHubArtifactError);
    await expect(c.downloadArtifact(repo, 1, 10)).rejects.toMatchObject({ code: 'artifact_expired' });
  });
});

describe('getFileContents byte integrity (T34, risk 2) — real Octokit, stubbed fetch', () => {
  async function withBody(body: Uint8Array, contentType = 'application/vnd.github.raw; charset=utf-8', status = 200) {
    const { Octokit } = await import('octokit');
    const calls: string[] = [];
    const octokit = new Octokit({
      auth: 'x',
      request: { fetch: async (url: string) => { calls.push(String(url)); return new Response(body, { status, headers: { 'content-type': contentType } }); } },
    });
    const c = new OctokitGitHubClient('ghp_unit');
    (c as unknown as { octokit: object }).octokit = octokit;
    return { c, calls };
  }
  const sha = async (b: Uint8Array) => (await import('node:crypto')).createHash('sha256').update(b).digest('hex');

  it('keeps a UTF-8 BOM, CRLF and invalid UTF-8 bytes exactly (the hash is over the real bytes)', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x6e, 0x61, 0x6d, 0x65, 0x3a, 0x20, 0x61, 0x0d, 0x0a, 0xff, 0xfe, 0x0a]);
    const { c } = await withBody(bytes);
    const f = await c.getFileContents(repo, '.github/workflows/devdigest-review.yml', 'main');
    expect(Array.from(f!.bytes)).toEqual(Array.from(bytes));
    expect(f!.sha256).toBe(await sha(bytes));
  });

  it('returns null for 404 and rejects a body over the cap instead of hashing a partial read', async () => {
    const nf = await withBody(new Uint8Array(), 'application/json', 404);
    expect(await nf.c.getFileContents(repo, 'x', 'main')).toBeNull();
    const big = await withBody(new Uint8Array(2 * 1024 * 1024));
    await expect(big.c.getFileContents(repo, 'x', 'main')).rejects.toThrow(/too large|exceeds/i);
  });
});

describe('listBranchCommits pagination and request amplification (T34, risk 3)', () => {
  const shas = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ sha: `c${from + i}` }));
  function stub(total: number) {
    const compare = vi.fn(async ({ page = 1, per_page = 100 }: { page?: number; per_page?: number }) => ({
      data: { total_commits: total, commits: shas(Math.max(0, Math.min(per_page, total - (page - 1) * per_page)), (page - 1) * per_page) },
    }));
    let live = 0;
    let peak = 0;
    const getCommit = vi.fn(async ({ ref }: { ref: string }) => {
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 1));
      live--;
      return { data: { files: [{ filename: `f-${ref}` }] } };
    });
    return { s: { rest: { repos: { compareCommitsWithBasehead: compare, getCommit } } }, compare, getCommit, peak: () => peak };
  }
  const opts = { branch: 'devdigest/ci', since: 'main' };

  it('pages through the compare result so commits beyond the first 100 are not dropped', async () => {
    const { s, compare } = stub(230);
    const out = await client(s).listBranchCommits(repo, opts);
    expect(out).toHaveLength(230);
    expect(compare).toHaveBeenCalledTimes(3);
  });

  it('bounds concurrent per-commit requests', async () => {
    const st = stub(60);
    await client(st.s).listBranchCommits(repo, opts);
    expect(st.getCommit).toHaveBeenCalledTimes(60);
    expect(st.peak()).toBeLessThanOrEqual(5);
  });

  it('fails closed (no silent truncation) when the branch is more than 250 commits ahead', async () => {
    const st = stub(400);
    await expect(client(st.s).listBranchCommits(repo, opts)).rejects.toThrow(/more than 250/);
    expect(st.getCommit).not.toHaveBeenCalled();
  });
});
