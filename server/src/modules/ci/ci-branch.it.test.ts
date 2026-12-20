import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import * as t from '../../db/schema.js';
import { ciApp, describeDocker, errCode, exportBody, post, seedAgent, seedInstallation, seedRepo, startCiWorld, type CiWorld } from '../../../test/helpers/ci-it.js';
import { FakeCiGitHub, SENTINEL_GH_TOKEN, sha256, REPO } from '../../../test/helpers/ci.js';

const HEAD = '1a'.repeat(20);
const LAST = '0b'.repeat(20);
const enc = (s: string) => new TextEncoder().encode(s);
type Commit = { branch: string; deletePaths: string[]; files: { path: string; contents: string }[]; expectedHead: string | null };

describeDocker('Export to CI: branch conflicts, ownership and safe updates (Testcontainers pg)', () => {
  let w: CiWorld;
  beforeAll(async () => {
    w = await startCiWorld();
    await seedRepo(w);
  });
  afterAll(async () => w?.pg.stop());
  beforeEach(async () => {
    await w.db.delete(t.ciRuns);
    await w.db.delete(t.ciInstallations);
  });

  const exportWith = async (gh: FakeCiGitHub, agentId: string, over: Record<string, unknown> = {}) => {
    const app = await ciApp(w, gh, { GITHUB_TOKEN: SENTINEL_GH_TOKEN, OPENAI_API_KEY: 'k' });
    try {
      return await post(app, `/agents/${agentId}/export-ci`, exportBody(over));
    } finally {
      await app.close();
    }
  };
  const rows = () => w.db.select().from(t.ciInstallations);
  const lastCommit = (gh: FakeCiGitHub) => {
    const c = gh.callsOf('commitFilesFastForward').at(-1);
    expect(c, 'expected a commitFilesFastForward call').toBeDefined();
    return c!.args[1] as Commit;
  };

  async function installed(over: Partial<typeof t.ciInstallations.$inferInsert> = {}) {
    const a = await seedAgent(w);
    const inst = await seedInstallation(w, a.id, { status: 'pending_pr', prNumber: 12, lastCommitSha: LAST, ...over });
    return { a, inst };
  }

  describe('reuse and foreign commits (AC-43..AC-46)', () => {
    it('AC-43: an open PR with the stored number gets one atomic commit and is reused (no second PR)', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'https://github.com/acme/widgets/pull/12', number: 12 }, commits: [] });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(200);
      expect(gh.callsOf('commitFilesFastForward')).toHaveLength(1);
      expect(lastCommit(gh).expectedHead).toBe(HEAD);
      expect(gh.callsOf('openPullRequest')).toHaveLength(0);
      expect(r.json.pr_url).toContain('/pull/12');
    });

    it('AC-43: an open PR with a different number is not treated as the installation PR', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'https://github.com/acme/widgets/pull/99', number: 99 }, commits: [{ sha: 'f'.repeat(40), paths: ['README.md'] }] });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('branch_conflict');
      expect(gh.callsOf('commitFilesFastForward')).toHaveLength(0);
    });

    it('AC-44: a branch without an open PR is compared with the last commit sha before anything is written', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: null, commits: [] });
      await exportWith(gh, a.id);
      const list = gh.callsOf('listBranchCommits');
      expect(list).toHaveLength(1);
      expect(list[0]!.args[1]).toEqual({ branch: 'devdigest/ci', since: LAST });
      expect(gh.calls.findIndex((c) => c.method === 'listBranchCommits')).toBeLessThan(gh.calls.findIndex((c) => c.method === 'commitFilesFastForward'));
    });

    it('AC-45: foreign commits without confirm_branch_reuse → 409 branch_conflict listing shas and paths, nothing written', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, commits: [{ sha: 'f1'.repeat(20), paths: ['docs/notes.md', 'src/x.ts'] }] });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('branch_conflict');
      expect(JSON.stringify(r.json.error.details)).toContain('f1'.repeat(20));
      expect(JSON.stringify(r.json.error.details)).toContain('docs/notes.md');
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-45: confirm_branch_reuse=true proceeds when the foreign commits touch no snapshot path', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, commits: [{ sha: 'f1'.repeat(20), paths: ['docs/notes.md'] }] });
      const r = await exportWith(gh, a.id, { confirm_branch_reuse: true });
      expect(r.status).toBe(200);
      expect(lastCommit(gh).expectedHead).toBe(HEAD);
    });

    it('AC-46: a foreign commit touching a snapshot path → 409 branch_conflict_paths even with confirm_branch_reuse', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, commits: [{ sha: 'f2'.repeat(20), paths: ['.devdigest/memory.jsonl'] }] });
      const r = await exportWith(gh, a.id, { confirm_branch_reuse: true });
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('branch_conflict_paths');
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-46: the same conflict is reported without confirm_branch_reuse too (paths win over reuse)', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, commits: [{ sha: 'f2'.repeat(20), paths: ['.github/workflows/devdigest-review.yml'] }] });
      expect(errCode(await exportWith(gh, a.id))).toMatch(/^branch_conflict(_paths)?$/);
      expect(gh.writes).toHaveLength(0);
    });
  });

  describe('safe branch updates (AC-47)', () => {
    it('AC-47: a head that moved after inspection → 409 branch_moved, the installation is unchanged', async () => {
      const { a, inst } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, commitResult: { status: 'branch_moved' } });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('branch_moved');
      const [row] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, inst.id));
      expect(row!.lastCommitSha).toBe(LAST);
      expect(row!.status).toBe('pending_pr');
    });

    it('AC-47: every branch write is a fast-forward from the inspected head and never forced', async () => {
      const { a } = await installed();
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 } });
      await exportWith(gh, a.id);
      const payload = lastCommit(gh) as Commit & Record<string, unknown>;
      expect(payload.expectedHead).toBe(HEAD);
      expect(payload).not.toHaveProperty('force');
      for (const m of ['updateRef', 'createRef', 'deleteBranch']) expect(gh.callsOf(m)).toHaveLength(0);
    });

    it('AC-47: a first export creates the branch only if it does not exist (expectedHead null)', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ heads: {} });
      await exportWith(gh, a.id);
      expect(lastCommit(gh).expectedHead).toBeNull();
    });

    it('AC-47: a branch that appeared concurrently (branch_exists) is a conflict, never an overwrite', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ heads: {}, commitResult: { status: 'branch_exists' } });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(409);
      expect(await rows()).toHaveLength(0);
    });
  });

  describe('ownership and obsolete paths (AC-106, AC-107)', () => {
    const OLD = '.devdigest/skills/old-skill.md';
    const owned = (extra: Record<string, string> = {}) => ({ '.devdigest/memory.jsonl': sha256(''), [OLD]: sha256('OLD BODY'), ...extra });

    it('AC-106: recorded paths absent from the new snapshot are deleted in the SAME commit as the new files', async () => {
      const { a } = await installed({ exportedFiles: owned() });
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, files: { [`${HEAD}:${OLD}`]: enc('OLD BODY') } });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(200);
      expect(gh.callsOf('commitFilesFastForward')).toHaveLength(1);
      const c = lastCommit(gh);
      expect(c.deletePaths).toEqual([OLD]);
      expect(c.files.length).toBeGreaterThan(0);
      expect(r.json.deleted_paths).toEqual([OLD]);
    });

    it('AC-106: the new exported_files record replaces the old one and drops the deleted path', async () => {
      const { a, inst } = await installed({ exportedFiles: owned() });
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, files: { [`${HEAD}:${OLD}`]: enc('OLD BODY') } });
      await exportWith(gh, a.id);
      const [row] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, inst.id));
      expect(Object.keys(row!.exportedFiles!)).not.toContain(OLD);
      expect(Object.keys(row!.exportedFiles!)).toContain('.github/workflows/devdigest-review.yml');
    });

    it('AC-106: never deletes a path that was never recorded', async () => {
      const { a } = await installed({ exportedFiles: owned() });
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, files: { [`${HEAD}:${OLD}`]: enc('OLD BODY'), [`${HEAD}:.devdigest/agents/hand-written.yaml`]: enc('x') } });
      await exportWith(gh, a.id);
      expect(lastCommit(gh).deletePaths).not.toContain('.devdigest/agents/hand-written.yaml');
    });

    it('AC-106: confirm_replace also removes the replaced installation\'s recorded paths absent from the new snapshot', async () => {
      const other = await seedAgent(w, { name: 'Replaced Agent' });
      await seedInstallation(w, other.id, { status: 'active', lastCommitSha: LAST, exportedFiles: { '.devdigest/agents/replaced-agent.yaml': sha256('M') } });
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, commits: [], files: { [`${HEAD}:.devdigest/agents/replaced-agent.yaml`]: enc('M') } });
      const r = await exportWith(gh, a.id, { confirm_replace: true, confirm_branch_reuse: true });
      expect(r.status).toBe(200);
      expect(lastCommit(gh).deletePaths).toEqual(['.devdigest/agents/replaced-agent.yaml']);
    });

    it('AC-106: the shared memory and runner paths are overwritten, not deleted, on replacement', async () => {
      const other = await seedAgent(w, { name: 'Replaced Agent B' });
      await seedInstallation(w, other.id, { status: 'active', exportedFiles: { '.devdigest/memory.jsonl': sha256(''), '.devdigest/runner/agent-runner.mjs': sha256('r') } });
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ heads: {}, files: {} });
      await exportWith(gh, a.id, { confirm_replace: true });
      const c = lastCommit(gh);
      expect(c.deletePaths).not.toContain('.devdigest/memory.jsonl');
      expect(c.deletePaths).not.toContain('.devdigest/runner/agent-runner.mjs');
      expect(c.files.map((f) => f.path)).toEqual(expect.arrayContaining(['.devdigest/memory.jsonl', '.devdigest/runner/agent-runner.mjs']));
    });

    it('AC-107: an obsolete path whose branch content differs from the recorded SHA-256 → 409 owned_files_conflict, nothing written', async () => {
      const { a } = await installed({ exportedFiles: owned() });
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, files: { [`${HEAD}:${OLD}`]: enc('EDITED BY A HUMAN') } });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('owned_files_conflict');
      expect(JSON.stringify(r.json.error.details)).toContain(OLD);
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-107: an obsolete path already gone from the branch is not a conflict and not deleted twice', async () => {
      const { a } = await installed({ exportedFiles: owned() });
      const gh = new FakeCiGitHub({ heads: { 'devdigest/ci': HEAD }, existingPr: { url: 'u', number: 12 }, files: {} });
      const r = await exportWith(gh, a.id);
      expect(r.status).toBe(200);
      expect(lastCommit(gh).deletePaths).not.toContain(OLD);
    });
  });
});
