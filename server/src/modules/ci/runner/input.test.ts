import { describe, it, expect } from 'vitest';
import { runRunner } from './main.js';
import { EXIT_ERROR, EXIT_FORK, MAX_PATCH_BYTES, MAX_REVIEW_FILES } from './constants.js';
import { BASE_SHA, HEAD_SHA, SENTINEL_GH_TOKEN, httpError, runnerWorld, type RunnerWorld } from '../../../../test/helpers/ci.js';

const file = (i: number, over: Record<string, unknown> = {}) => ({
  path: `src/f${i}.ts`,
  additions: 2,
  deletions: 0,
  patch: '@@ -1,1 +1,3 @@\n a\n+b\n+c',
  ...over,
});

async function run(w: RunnerWorld = {}) {
  const world = runnerWorld(w);
  const code = await runRunner(world.deps);
  return { ...world, code, art: world.written.has('devdigest-result.json') ? world.artifact() : null };
}
const expectFailed = (r: Awaited<ReturnType<typeof run>>, error_code: string, code = EXIT_ERROR) => {
  expect(r.art).toMatchObject({ execution_status: 'failed', error_code, verdict: null });
  expect(r.llm.requests).toHaveLength(0);
  expect(r.code).toBe(code);
};

describe('runner input stage: node, fork, secrets', () => {
  it('AC-68: Node below 22 → failed/node_unsupported before any GitHub or LLM call', async () => {
    const r = await run({ nodeVersion: '20.18.0' });
    expectFailed(r, 'node_unsupported');
    expect(r.gh.calls).toHaveLength(0);
  });

  it('AC-68: Node 22 and newer are accepted (boundary)', async () => {
    for (const v of ['22.0.0', '24.1.0']) {
      const r = await run({ nodeVersion: v });
      expect(r.art).toMatchObject({ execution_status: 'completed' });
    }
  });

  it('AC-68: advisory mode still exits 0 for node_unsupported', async () => {
    const r = await run({ nodeVersion: '18.0.0', failOn: 'never' });
    expect(r.art).toMatchObject({ error_code: 'node_unsupported' });
    expect(r.code).toBe(0);
  });

  it('AC-59: a fork PR is skipped/fork_pr with exit 3 (blocking) and no LLM call', async () => {
    const r = await run({ eventHeadRepo: 'mallory/widgets' });
    expect(r.art).toMatchObject({ execution_status: 'skipped', error_code: 'fork_pr', verdict: null });
    expect(r.llm.requests).toHaveLength(0);
    expect(r.factoryCalls).toHaveLength(0);
    expect(r.code).toBe(EXIT_FORK);
  });

  it('AC-59: advisory mode exits 0 for a fork PR', async () => {
    const r = await run({ eventHeadRepo: 'mallory/widgets', failOn: 'never' });
    expect(r.art).toMatchObject({ execution_status: 'skipped', error_code: 'fork_pr' });
    expect(r.code).toBe(0);
  });

  it('AC-59: a missing head repository fails closed as fork_pr', async () => {
    const r = await run({ eventHeadRepo: null });
    expect(r.art).toMatchObject({ execution_status: 'skipped', error_code: 'fork_pr' });
    expect(r.llm.requests).toHaveLength(0);
  });

  it('AC-59: a fork PR makes no GitHub write and exposes no secret to a log', async () => {
    const r = await run({ eventHeadRepo: 'mallory/widgets' });
    expect(r.gh.writes).toHaveLength(0);
    expect(r.logs.map((l) => l.line).join('\n')).not.toContain(SENTINEL_GH_TOKEN);
  });

  it('AC-60: an empty provider secret on a same-repo PR → failed/llm_secret_missing, no LLM call', async () => {
    const r = await run({ env: { OPENAI_API_KEY: '' } });
    expectFailed(r, 'llm_secret_missing');
    expect(r.factoryCalls).toHaveLength(0);
  });

  it('AC-60: an unset provider secret behaves like an empty one', async () => {
    const r = await run({ env: { OPENAI_API_KEY: undefined } });
    expectFailed(r, 'llm_secret_missing');
  });

  it('AC-60: only the key of the manifest provider counts (openrouter agent, openai key set)', async () => {
    const r = await run({ provider: 'openrouter', env: { OPENROUTER_API_KEY: '', OPENAI_API_KEY: 'sk-other' } });
    expectFailed(r, 'llm_secret_missing');
  });

  it('AC-60: the fork check wins over the secret check (a fork run never reaches the key)', async () => {
    const r = await run({ eventHeadRepo: 'mallory/widgets', env: { OPENAI_API_KEY: '' } });
    expect(r.art).toMatchObject({ error_code: 'fork_pr' });
  });

  it('AC-60: a provider without a runner adapter → failed/provider_unsupported', async () => {
    const r = await run({ provider: 'anthropic' });
    expectFailed(r, 'provider_unsupported');
  });
});

describe('runner input stage: base-commit config (AC-56, AC-108)', () => {
  it('AC-56: reads only the event, the manifest, the listed skills and memory — never other files', async () => {
    const r = await run({ skills: { 'owasp-top-10': 'a', 'unlisted-skill': 'b' }, manifestSkills: ['owasp-top-10'] });
    const allowed = new Set([
      '/github/event.json',
      '.devdigest/agents/security-reviewer.yaml',
      '.devdigest/skills/owasp-top-10.md',
      '.devdigest/memory.jsonl',
    ]);
    expect(r.reads.length).toBeGreaterThan(0);
    for (const p of r.reads) expect(allowed.has(p), `unexpected read: ${p}`).toBe(true);
    expect(r.reads).not.toContain('.devdigest/agents/other-agent.yaml');
    expect(r.reads).not.toContain('.devdigest/skills/unlisted-skill.md');
  });

  it('AC-56: the diff comes only from GitHub getPullRequest, with the GITHUB_TOKEN-bound client', async () => {
    const r = await run();
    expect(r.gh.callsOf('getPullRequest').length).toBeGreaterThanOrEqual(1);
    expect(r.gh.callsOf('getPullRequest')[0]!.args[1]).toBe(7);
  });

  it('AC-108: an absent manifest → failed/config_invalid', async () => {
    expectFailed(await run({ omit: ['.devdigest/agents/security-reviewer.yaml'] }), 'config_invalid');
  });

  it('AC-108: a listed skill that is absent → failed/config_invalid', async () => {
    expectFailed(await run({ omit: ['.devdigest/skills/owasp-top-10.md'] }), 'config_invalid');
  });

  it('AC-108: a manifest whose agent slug differs from --agent → failed/config_invalid', async () => {
    expectFailed(await run({ manifestSlugOverride: 'Another Agent' }), 'config_invalid');
  });

  it('AC-108: a human-readable manifest name that slugifies to --agent is accepted', async () => {
    const r = await run({ manifestSlugOverride: 'Security Reviewer' });
    expect(r.art).toMatchObject({ execution_status: 'completed', agent: 'security-reviewer' });
  });

  it('AC-108: a schema-invalid manifest → failed/config_invalid', async () => {
    const world = runnerWorld();
    world.files.set('.devdigest/agents/security-reviewer.yaml', 'name: ""\nprovider: nope\n');
    const code = await runRunner(world.deps);
    expect(world.artifact()).toMatchObject({ error_code: 'config_invalid' });
    expect(code).toBe(EXIT_ERROR);
  });

  it('AC-108: a missing --agent argument never falls back to another file', async () => {
    const world = runnerWorld();
    world.deps.argv = [];
    await runRunner(world.deps);
    expect(world.reads.filter((p) => p.startsWith('.devdigest/agents/'))).toEqual([]);
    expect(world.llm.requests).toHaveLength(0);
  });
});

describe('runner input stage: diff completeness and size (AC-97, AC-98)', () => {
  it('AC-97: fewer listed files than changed_files → failed/diff_unavailable', async () => {
    expectFailed(await run({ gh: { pulls: [{ files_count: 3, files: [file(1), file(2)] }] } }), 'diff_unavailable');
  });

  it('AC-97: a file with additions+deletions > 0 and no patch → failed/diff_unavailable', async () => {
    expectFailed(
      await run({ gh: { pulls: [{ files_count: 2, files: [file(1), file(2, { patch: undefined })] }] } }),
      'diff_unavailable',
    );
  });

  it('AC-97: a binary file with zero additions and deletions and no patch is a complete diff', async () => {
    const r = await run({
      gh: { pulls: [{ files_count: 2, files: [file(1), file(2, { additions: 0, deletions: 0, patch: undefined })] }] },
    });
    expect(r.art).toMatchObject({ execution_status: 'completed' });
    expect(r.llm.requests).toHaveLength(1);
  });

  it('AC-98: changed_files > 100 → failed/diff_too_large before any patch is used', async () => {
    const r = await run({ gh: { pulls: [{ files_count: MAX_REVIEW_FILES + 1, files: [file(1, { patch: 'x'.repeat(10) })] }] } });
    expectFailed(r, 'diff_too_large');
    expect(r.gh.callsOf('getPullRequest')).toHaveLength(1); // no second revision pass, no patch work
  });

  it('AC-98: exactly 100 complete files is allowed (boundary)', async () => {
    const files = Array.from({ length: MAX_REVIEW_FILES }, (_, i) => file(i, { patch: '@@ -1 +1,2 @@\n a\n+b' }));
    const r = await run({ gh: { pulls: [{ files_count: MAX_REVIEW_FILES, files }] } });
    expect(r.art).toMatchObject({ execution_status: 'completed' });
  });

  it('AC-98: a complete diff above 256 KiB of patch text → failed/diff_too_large', async () => {
    const big = file(1, { patch: '@@ -1 +1,2 @@\n' + '+x'.repeat(MAX_PATCH_BYTES) });
    expectFailed(await run({ gh: { pulls: [{ files_count: 1, files: [big] }] } }), 'diff_too_large');
  });

  it('AC-98: a diff of exactly 256 KiB is allowed (boundary)', async () => {
    const patch = 'x'.repeat(MAX_PATCH_BYTES);
    const r = await run({ gh: { pulls: [{ files_count: 1, files: [file(1, { patch })] }] } });
    expect(r.art).toMatchObject({ execution_status: 'completed' });
  });

  it('AC-98: advisory mode exits 0 for diff_too_large and the artifact still carries the code', async () => {
    const r = await run({ failOn: 'never', gh: { pulls: [{ files_count: 500 }] } });
    expect(r.art).toMatchObject({ error_code: 'diff_too_large' });
    expect(r.code).toBe(0);
  });
});

describe('runner input stage: revision consistency (AC-105)', () => {
  it('AC-105: a first getPullRequest head_sha that differs from the event → failed/pr_revision_changed', async () => {
    const r = await run({ gh: { pulls: [{ head_sha: 'd'.repeat(40) }] } });
    expectFailed(r, 'pr_revision_changed');
    expect(r.art).toMatchObject({ head_sha: HEAD_SHA });
  });

  it('AC-105: a base_sha that differs from the event → failed/pr_revision_changed (strict base check)', async () => {
    expectFailed(await run({ gh: { pulls: [{ base_sha: 'e'.repeat(40) }] } }), 'pr_revision_changed');
  });

  it('AC-105: a missing base_sha fails closed', async () => {
    expectFailed(await run({ gh: { pulls: [{ base_sha: null }] } }), 'pr_revision_changed');
  });

  it.each([
    ['head sha', { head_sha: 'd'.repeat(40) }],
    ['base sha', { base_sha: 'e'.repeat(40) }],
    ['file count', { files_count: 2, files: [file(1), file(2)] }],
    ['file list', { files: [file(9)] }],
  ])('AC-105: a second getPullRequest that differs in %s → failed/pr_revision_changed, no LLM call', async (_n, second) => {
    const r = await run({ gh: { pulls: [{}, second] } });
    expectFailed(r, 'pr_revision_changed');
    expect(r.gh.callsOf('getPullRequest')).toHaveLength(2);
  });

  it('AC-105: either getPullRequest call failing → failed/pr_revision_changed, never pass', async () => {
    expectFailed(await run({ gh: { pulls: [httpError(502, 'bad gateway')] } }), 'pr_revision_changed');
    expectFailed(await run({ gh: { pulls: [{}, httpError(502, 'bad gateway')] } }), 'pr_revision_changed');
  });

  it('AC-105: an unchanged revision is reviewed and the review is pinned to the event head SHA', async () => {
    const r = await run();
    expect(r.art).toMatchObject({ execution_status: 'completed', head_sha: HEAD_SHA, base_sha: BASE_SHA });
    const review = r.gh.callsOf('postReview')[0]!.args[2] as { commit_id?: string };
    expect(review.commit_id).toBe(HEAD_SHA);
  });

  it('AC-105: a revision change never reaches the LLM and posts nothing to GitHub', async () => {
    const r = await run({ gh: { pulls: [{}, { head_sha: 'd'.repeat(40) }] } });
    expect(r.llm.requests).toHaveLength(0);
    expect(r.gh.writes).toHaveLength(0);
  });

  it('AC-108: skills and manifest are still read only from the base checkout when the revision changes', async () => {
    const r = await run({ gh: { pulls: [{ head_sha: 'd'.repeat(40) }] } });
    expect(r.reads.every((p) => p.startsWith('.devdigest/') || p === '/github/event.json')).toBe(true);
  });
});
