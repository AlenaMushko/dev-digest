import { describe, it, expect, vi } from 'vitest';
import { executeRun } from '../src/modules/eval/executor.js';
import { canonicalJson, freezeRun, sha256Hex, type FreezeInput } from '../src/modules/eval/domain/hashes.js';
import { EvalService } from '../src/modules/eval/service.js';
import {
  AGENT,
  FakeAgentReader,
  FakeCaseStore,
  FakeFindingReader,
  FakeRunStore,
  ScriptedLLM,
  WS,
  makeAgent,
  type LlmCall,
  type ReviewFixture,
} from './helpers/eval-fakes.js';

/**
 * Snapshot runs with fakes (spec AC-16 … AC-22, AC-48b). No database, no network, no real model:
 * ScriptedLLM answers per case from the diff text it receives.
 */

const SK = 'sk_' + 'live_' + 'a1b2c3d4e5f6'.repeat(2);
const diffFor = (path: string) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, '@@ -1,2 +1,3 @@', ' l1', '+l2', ' l3'].join('\n');
const must = (file: string, line = 2) => ({ expect: 'must_find' as const, file, start_line: line });

/** Handler: findings by file mentioned in the diff the model sees. */
const byFile =
  (map: Record<string, ReviewFixture>) =>
  (c: LlmCall): ReviewFixture => {
    for (const [file, fx] of Object.entries(map)) if (c.user.includes(file)) return fx;
    return {};
  };

function setup(opts: { llm?: ScriptedLLM; skills?: { name: string; version: number; body: string }[] } = {}) {
  const cases = new FakeCaseStore();
  const runs = new FakeRunStore();
  const agents = new FakeAgentReader();
  agents.skills = opts.skills ?? [
    { name: 'secrets', version: 2, body: 'SKILL-ONE-BODY' },
    { name: 'ssrf', version: 1, body: 'SKILL-TWO-BODY' },
  ];
  const llm = opts.llm ?? new ScriptedLLM(() => ({}));
  const clock = () => new Date('2026-12-13T10:00:00Z');
  const started: string[] = [];
  const executor = { run: vi.fn(async (id: string) => void started.push(id)) };
  const service = new EvalService({ cases, runs, agents, findings: new FakeFindingReader(), executor, clock });
  const exec = (id: string, over: Partial<{ llm: ScriptedLLM }> = {}) =>
    executeRun({ repo: runs, llm: { resolve: async () => over.llm ?? llm }, clock }, id);
  const seedCase = (name: string, file: string, expected = [must(file)]) =>
    cases.seed({ name, input_diff: diffFor(file), expected_output: expected });
  return { cases, runs, agents, llm, executor, started, service, exec, seedCase };
}

describe('AC-16 starting a run', () => {
  it('AC-16 returns the run id with status queued and starts the executor once', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    const res = await t.service.startRun(WS, AGENT, {});
    // 202 body
    expect(res).toEqual({ run_id: expect.any(String), status: 'queued' });
    // the executor was started for exactly that run
    expect(t.started).toEqual([res.run_id]);
  });

  it('AC-16 covers all cases with scope all, and one case with scope case', async () => {
    const t = setup();
    const a = t.seedCase('a', 'src/a.ts');
    t.seedCase('b', 'src/b.ts');
    const all = await t.service.startRun(WS, AGENT, {});
    // without case_id: every case
    expect(t.runs.get(all.run_id).rec).toMatchObject({ scope: 'all', casesTotal: 2 });
    await t.exec(all.run_id);
    const one = await t.service.startRun(WS, AGENT, { case_id: a.id });
    // with case_id: just that case
    expect(t.runs.get(one.run_id).rec).toMatchObject({ scope: 'case', casesTotal: 1 });
    expect(t.runs.get(one.run_id).rec.casesSnapshot.map((c) => c.name)).toEqual(['a']);
  });

  it('AC-16 answers 404 for a case_id that does not belong to the agent', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    t.cases.seed({ name: 'foreign' }, WS, 'agent-2');
    const foreign = t.cases.rows.find((r) => r.name === 'foreign')!;
    // someone else's case cannot be run through this agent
    await expect(t.service.startRun(WS, AGENT, { case_id: foreign.id })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('AC-17 snapshot and hashes', () => {
  const base = (): FreezeInput => ({
    cases: [
      { id: 'c2', name: 'b', input_diff: 'd2', input_files: null, input_meta: null, expected_output: [{ expect: 'must_find', file: 'f', start_line: 1 }] },
      { id: 'c1', name: 'a', input_diff: 'd1', input_files: [{ path: 'p', content: 'x' }], input_meta: { pr_title: 't' }, expected_output: [] },
    ],
    agent: { version: 3, provider: 'openai', model: 'gpt-4.1', system_prompt: 'P', output_schema: null, strategy: 'single-pass' },
    skillBlocks: [{ name: 's', version: 1, body: 'B' }],
  });

  it('AC-17 canonicalJson sorts object keys at every depth and keeps array order', () => {
    // keys sorted, nested keys sorted, arrays untouched
    expect(canonicalJson({ b: 1, a: { d: 1, c: [3, 2, 1] } })).toBe('{"a":{"c":[3,2,1],"d":1},"b":1}');
  });

  it('AC-17 sha256Hex is the standard SHA-256 in lowercase hex', () => {
    // the well-known digest of "abc"
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('AC-17 freezes full 64-hex hashes, the agent version and the effective config', () => {
    const f = freezeRun(base());
    // full SHA-256 values
    expect(f.dataset_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(f.config_hash).toMatch(/^[0-9a-f]{64}$/);
    // agent version is carried
    expect(f.agent_version).toBe(3);
    // config holds provider, model, prompt, strategy and the ordered skill blocks with full content
    expect(f.agent_config).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      system_prompt: 'P',
      strategy: 'single-pass',
      skills: [{ name: 's', version: 1, body: 'B' }],
    });
    // ci_fail_on and repo_intel are not part of the eval config
    expect(Object.keys(f.agent_config)).not.toContain('ci_fail_on');
    expect(Object.keys(f.agent_config)).not.toContain('repo_intel');
  });

  it('AC-17 dataset_hash ignores case order and non-content fields but reacts to content', () => {
    const a = freezeRun(base());
    const reordered = base();
    reordered.cases.reverse();
    // the hash covers cases sorted by id, so order does not matter
    expect(freezeRun(reordered).dataset_hash).toBe(a.dataset_hash);
    const edited = base();
    edited.cases[0]!.expected_output = [];
    // changing an expectation changes the dataset
    expect(freezeRun(edited).dataset_hash).not.toBe(a.dataset_hash);
    // the prompt is not part of the dataset
    const prompt = base();
    prompt.agent.system_prompt = 'Q';
    expect(freezeRun(prompt).dataset_hash).toBe(a.dataset_hash);
  });

  it('AC-17 EC-20 config_hash reacts to prompt, model and skill content, not to the dataset', () => {
    const a = freezeRun(base());
    const prompt = base();
    prompt.agent.system_prompt = 'Q';
    // a new prompt changes the config
    expect(freezeRun(prompt).config_hash).not.toBe(a.config_hash);
    const model = base();
    model.agent.model = 'gpt-4o';
    // a new model changes the config
    expect(freezeRun(model).config_hash).not.toBe(a.config_hash);
    const skill = base();
    skill.skillBlocks[0]!.body = 'B edited';
    // a skill text edit changes the config hash even though agent.version is the same
    expect(freezeRun(skill).config_hash).not.toBe(a.config_hash);
    expect(freezeRun(skill).agent_version).toBe(3);
    const data = base();
    data.cases[0]!.name = 'renamed';
    // dataset edits leave the config hash alone
    expect(freezeRun(data).config_hash).toBe(a.config_hash);
  });

  it('AC-17 returns a deep copy: later edits to the inputs never reach the snapshot', () => {
    const input = base();
    const f = freezeRun(input);
    const before = JSON.stringify(f);
    input.cases[0]!.input_diff = 'CHANGED';
    input.cases[1]!.expected_output.push({ expect: 'must_find', file: 'z', start_line: 1 });
    input.agent.system_prompt = 'CHANGED';
    input.skillBlocks[0]!.body = 'CHANGED';
    // nothing in the frozen run moved
    expect(JSON.stringify(f)).toBe(before);
  });

  it('AC-17 EC-8 EC-9 a run is unaffected by edits to cases, the agent and a skill after it started', async () => {
    const llm = new ScriptedLLM(byFile({ 'src/a.ts': { findings: [{ file: 'src/a.ts', start_line: 2 }] } }));
    const t = setup({ llm });
    const c = t.seedCase('a', 'src/a.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    // edit everything the run was built from, then execute
    c.input_diff = diffFor('src/zzz.ts');
    c.expected_output = [];
    c.name = 'edited';
    t.agents.agent = makeAgent({ system_prompt: 'NEW PROMPT', version: 4 });
    t.agents.skills[0]!.body = 'NEW-SKILL';
    await t.cases.remove(WS, c.id);
    await t.exec(run_id);
    const call = llm.calls[0]!;
    const seen = `${call.system}\n${call.user}`;
    // the model saw the frozen prompt, skill and diff
    expect(seen).toContain('You are a security-focused PR reviewer.');
    expect(seen).toContain('SKILL-ONE-BODY');
    expect(seen).toContain('src/a.ts');
    // and nothing of the later edits
    expect(seen).not.toContain('NEW PROMPT');
    expect(seen).not.toContain('NEW-SKILL');
    expect(seen).not.toContain('src/zzz.ts');
    // the stored result keeps the original name and agent version
    const row = t.runs.get(run_id);
    expect(row.results[0]).toMatchObject({ name: 'a', status: 'pass' });
    expect(row.rec.agentVersion).toBe(3);
  });

  it('AC-17 the second run records the new agent version and a different config hash after a prompt edit', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    const first = await t.service.startRun(WS, AGENT, {});
    await t.exec(first.run_id);
    t.agents.agent = makeAgent({ system_prompt: 'Better prompt.', version: 4 });
    const second = await t.service.startRun(WS, AGENT, {});
    // version bumped
    expect(t.runs.get(second.run_id).rec.agentVersion).toBe(4);
    // config differs, dataset does not
    expect(t.runs.get(second.run_id).rec.configHash).not.toBe(t.runs.get(first.run_id).rec.configHash);
    expect(t.runs.get(second.run_id).rec.datasetHash).toBe(t.runs.get(first.run_id).rec.datasetHash);
  });
});

describe('AC-18 / AC-21 executing the snapshot', () => {
  it('AC-18 writes one result per case and aggregates recall, precision and grounding', async () => {
    const llm = new ScriptedLLM(
      byFile({ 'src/a.ts': { findings: [{ file: 'src/a.ts', start_line: 2 }] }, 'src/b.ts': {}, 'src/clean.ts': {} }),
    );
    const t = setup({ llm });
    t.seedCase('a-hit', 'src/a.ts'); // found
    t.seedCase('b-miss', 'src/b.ts'); // must_find, model reports nothing
    t.seedCase('clean', 'src/clean.ts', []); // clean diff, model reports nothing
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    const row = t.runs.get(run_id);
    // three result rows, one per case
    expect(row.results.map((r) => [r.name, r.status]).sort()).toEqual([['a-hit', 'pass'], ['b-miss', 'fail'], ['clean', 'pass']]);
    // per-case counts
    expect(row.results.find((r) => r.name === 'b-miss')).toMatchObject({ tp: 0, fp: 0, fn: 1, expected: 1, got: 0, pass: false });
    expect(row.results.find((r) => r.name === 'a-hit')).toMatchObject({ tp: 1, fp: 0, fn: 0, expected: 1, got: 1, pass: true });
    // run metrics: TP 1, FN 1, FP 0
    expect(row.finish).toMatchObject({ status: 'succeeded', tp: 1, fp: 0, fn: 1, cases_passed: 2, errored_cases: 0 });
    // recall 1 / (1 + 1)
    expect(row.finish!.recall).toBe(0.5);
    // precision 1 / (1 + 0)
    expect(row.finish!.precision).toBe(1);
    // one finding kept, none dropped
    expect(row.finish!.grounding_pass_rate).toBe(1);
  });

  it('AC-18 keeps dropped findings with their reason and fails the case on an invalid citation', async () => {
    const llm = new ScriptedLLM(() => ({
      findings: [{ file: 'src/a.ts', start_line: 2 }, { file: 'src/a.ts', start_line: 999 }],
    }));
    const t = setup({ llm });
    t.seedCase('a', 'src/a.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    const row = t.runs.get(run_id);
    const r = row.results[0]!;
    // the hallucinated line 999 was dropped by grounding, with a reason
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0]!.reason).toEqual(expect.any(String));
    // the grounded finding matched, but the strict rule fails the case
    expect([r.tp, r.invalid_citations, r.pass, r.status]).toEqual([1, 1, false, 'fail']);
    // run level: 1 kept of 2 returned, one invalid citation
    expect(row.finish!.grounding_pass_rate).toBe(0.5);
    expect(row.finish!.invalid_citations).toBe(1);
  });

  it('AC-18 runs at most 3 cases in parallel, and does use the parallelism', async () => {
    const llm = new ScriptedLLM(() => ({}), { delayMs: 25 });
    const t = setup({ llm });
    for (let i = 0; i < 9; i++) t.seedCase(`c${i}`, `src/f${i}.ts`, []);
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    // never more than 3 model calls at once
    expect(llm.maxInFlight).toBeLessThanOrEqual(3);
    // and it reached 3, so the limit is a cap, not serial execution
    expect(llm.maxInFlight).toBe(3);
    // every case was executed exactly once
    expect(llm.calls).toHaveLength(9);
    expect(t.runs.get(run_id).results).toHaveLength(9);
  });

  it('AC-18 sums the per-case cost, and reports null when no case reported one', async () => {
    const t = setup({ llm: new ScriptedLLM(() => ({ costUsd: 0.01 })) });
    t.seedCase('a', 'src/a.ts', []);
    t.seedCase('b', 'src/b.ts', []);
    const r1 = await t.service.startRun(WS, AGENT, {});
    await t.exec(r1.run_id);
    // 2 x 0.01
    expect(t.runs.get(r1.run_id).finish!.cost_usd).toBeCloseTo(0.02, 10);
    // tokens add up: 2 x (100 in, 50 out)
    expect(t.runs.get(r1.run_id).finish).toMatchObject({ tokens_in: 200, tokens_out: 100 });

    const none = setup({ llm: new ScriptedLLM(() => ({ costUsd: null })) });
    none.seedCase('a', 'src/a.ts', []);
    const r2 = await none.service.startRun(WS, AGENT, {});
    await none.exec(r2.run_id);
    // no cost reported anywhere: null, not 0
    expect(none.runs.get(r2.run_id).finish!.cost_usd).toBeNull();
  });

  it('AC-21 records status, timing, hashes and the frozen config on the run', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts', []);
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    const row = t.runs.get(run_id);
    // run identity and config
    expect(row.rec).toMatchObject({
      workspaceId: WS,
      agentId: AGENT,
      scope: 'all',
      provider: 'openai',
      model: 'gpt-4.1',
      agentVersion: 3,
      casesTotal: 1,
    });
    // both hashes are kept in full
    expect(row.rec.datasetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.rec.configHash).toMatch(/^[0-9a-f]{64}$/);
    // the run was marked running and finished
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(row.status).toBe('succeeded');
    // finishing recorded counts, duration and time
    expect(row.finish).toMatchObject({ cases_passed: 1, errored_cases: 0, error: null });
    expect(row.finish!.duration_ms).toBeGreaterThanOrEqual(0);
    expect(row.finish!.finished_at).toBeInstanceOf(Date);
  });

  it('AC-21 reports null metrics, not 0, for a clean run where the model says nothing', async () => {
    const t = setup();
    t.seedCase('clean', 'src/clean.ts', []);
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    // nothing expected, nothing reported: undefined ratios
    expect(t.runs.get(run_id).finish).toMatchObject({ recall: null, precision: null, grounding_pass_rate: null });
  });
});

describe('AC-20 case errors', () => {
  const failingFor = (file: string) =>
    new ScriptedLLM((c) => {
      if (c.user.includes(file)) throw new Error('provider timeout');
      return c.user.includes('src/a.ts') ? { findings: [{ file: 'src/a.ts', start_line: 2 }] } : {};
    });

  it('AC-20 stores an errored case with its message, excludes it from metrics and still succeeds the run', async () => {
    const t = setup({ llm: failingFor('src/b.ts') });
    t.seedCase('a', 'src/a.ts');
    t.seedCase('b', 'src/b.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    const row = t.runs.get(run_id);
    // the failed case is an error row with the message
    expect(row.results.find((r) => r.name === 'b')).toMatchObject({ status: 'error', pass: false });
    expect(row.results.find((r) => r.name === 'b')!.error).toContain('provider timeout');
    // the run still succeeds
    expect(row.status).toBe('succeeded');
    expect(row.finish).toMatchObject({ errored_cases: 1, cases_passed: 1 });
    // metrics ignore the errored case: only case a counts (1 TP, 0 FN)
    expect(row.finish).toMatchObject({ tp: 1, fn: 0, recall: 1 });
  });

  it('AC-20 fails the run when every case errors', async () => {
    const t = setup({ llm: new ScriptedLLM(() => { throw new Error('401 invalid key'); }) });
    t.seedCase('a', 'src/a.ts');
    t.seedCase('b', 'src/b.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    const row = t.runs.get(run_id);
    // all cases errored: the run itself failed
    expect(row.status).toBe('failed');
    expect(row.finish).toMatchObject({ errored_cases: 2, cases_passed: 0, recall: null, precision: null });
  });

  it('AC-20 EC-11 fails the run (never leaves it running) when the provider cannot be resolved', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await executeRun(
      { repo: t.runs, llm: { resolve: async () => { throw new Error('no API key for openai'); } }, clock: () => new Date() },
      run_id,
    );
    const row = t.runs.get(run_id);
    // a failed run with a readable error
    expect(row.status).toBe('failed');
    expect(row.error).toEqual(expect.any(String));
  });

  it('AC-20 masks secrets in a persisted error message', async () => {
    const t = setup({ llm: new ScriptedLLM(() => { throw new Error(`upstream rejected ${SK}`); }) });
    t.seedCase('a', 'src/a.ts');
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    // the key never reaches the stored error
    expect(t.runs.get(run_id).results[0]!.error!.includes(SK)).toBe(false);
  });
});

describe('AC-48 snapshot is redacted again before the model call', () => {
  it('AC-48 never sends a secret to the model even when the stored snapshot still holds one', async () => {
    const llm = new ScriptedLLM(() => ({}));
    const t = setup({ llm });
    const c = t.seedCase('legacy', 'src/a.ts', []);
    c.input_diff = `${diffFor('src/a.ts')}\n+const k = "${SK}";`;
    const { run_id } = await t.service.startRun(WS, AGENT, {});
    await t.exec(run_id);
    // the model saw the masked diff only
    expect(llm.calls[0]!.user.includes(SK)).toBe(false);
  });
});

describe('AC-19 start guards', () => {
  it('AC-19 answers 422 no_eval_cases and creates no run when the agent has no cases', async () => {
    const t = setup();
    await expect(t.service.startRun(WS, AGENT, {})).rejects.toMatchObject({ statusCode: 422, code: 'no_eval_cases' });
    // nothing was created or started
    expect(t.runs.runs).toHaveLength(0);
    expect(t.started).toHaveLength(0);
  });

  it('AC-19 EC-12 answers 409 with the active run id on a second start', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    const first = await t.service.startRun(WS, AGENT, {});
    const err = await t.service.startRun(WS, AGENT, {}).catch((e) => e);
    // conflict, naming the run that is already active
    expect(err).toMatchObject({ statusCode: 409 });
    expect(err.details).toMatchObject({ run_id: first.run_id });
    // no second run row, no second executor start
    expect(t.runs.runs).toHaveLength(1);
    expect(t.started).toEqual([first.run_id]);
  });

  it('AC-19 lets exactly one of two concurrent starts win', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    const results = await Promise.allSettled([t.service.startRun(WS, AGENT, {}), t.service.startRun(WS, AGENT, {})]);
    // one fulfilled, one rejected with 409
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ statusCode: 409 });
    // a single run exists
    expect(t.runs.runs).toHaveLength(1);
  });

  it('AC-19 maps a unique violation raised by the insert to 409 (no read-then-insert)', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    // the store says "free" on read, but the insert loses the race
    t.runs.findActiveRun = async () => null;
    t.runs.forceConflict = true;
    await expect(t.service.startRun(WS, AGENT, {})).rejects.toMatchObject({ statusCode: 409 });
    // still no run and no executor start
    expect(t.started).toHaveLength(0);
  });

  it('AC-19 allows a new run once the previous one has finished', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts', []);
    const first = await t.service.startRun(WS, AGENT, {});
    await t.exec(first.run_id);
    // the active-run slot is free again
    await expect(t.service.startRun(WS, AGENT, {})).resolves.toMatchObject({ status: 'queued' });
  });

  it('AC-19 answers 404 for an agent outside the workspace', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts');
    // wrong workspace
    await expect(t.service.startRun('ws-other', AGENT, {})).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('AC-22 boot reaper', () => {
  it('AC-22 EC-10 marks queued and running runs failed/interrupted and leaves finished ones alone', async () => {
    const t = setup();
    t.seedCase('a', 'src/a.ts', []);
    const done = await t.service.startRun(WS, AGENT, {});
    await t.exec(done.run_id);
    const queued = await t.service.startRun(WS, AGENT, {});
    // a second agent's run left in `running`
    t.runs.runs.push({ ...structuredClone(t.runs.get(queued.run_id)), id: 'run-x', status: 'running', rec: { ...t.runs.get(queued.run_id).rec, agentId: 'agent-2' } } as never);
    // two runs were in flight when the server died
    expect(await t.service.reapInterrupted()).toBe(2);
    // both are failed with the interrupted reason
    expect(t.runs.get(queued.run_id)).toMatchObject({ status: 'failed', error: 'interrupted' });
    expect(t.runs.get('run-x')).toMatchObject({ status: 'failed', error: 'interrupted' });
    // the finished run keeps its result
    expect(t.runs.get(done.run_id).status).toBe('succeeded');
    // nothing left to reap
    expect(await t.service.reapInterrupted()).toBe(0);
  });
});
