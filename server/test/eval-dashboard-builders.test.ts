import { describe, it, expect } from 'vitest';
import type { EvalAgentConfig, EvalRunResult } from '@devdigest/shared';
import {
  buildCompare,
  buildDashboard,
  computeAlert,
  isComparable,
  type RunDetailRecord,
  type RunSummaryRecord,
} from '../src/modules/eval/domain/builders.js';

/**
 * Comparability, regression alert, dashboard and compare builders (spec AC-32, AC-33, AC-50).
 * Pure functions over run records; hashes share an 8-char prefix where the test needs
 * "equal version label, different full hash".
 */

let seq = 0;
const H = (prefix: string, tail: string) => prefix.padEnd(8, '0') + tail.padEnd(56, '0');

function run(over: Partial<RunSummaryRecord> = {}): RunSummaryRecord {
  seq++;
  return {
    id: `run-${seq}`,
    agent_id: 'ag1',
    scope: 'all',
    status: 'succeeded',
    provider: 'openai',
    model: 'gpt-4.1',
    agent_version: 1,
    dataset_version: 'aaaaaaaa',
    config_version: 'cccccccc',
    cases_total: 20,
    cases_done: 20,
    cases_passed: 16,
    errored_cases: 0,
    recall: 0.8,
    precision: 0.9,
    grounding_pass_rate: 0.95,
    invalid_citations: 1,
    tp: 16,
    fp: 2,
    fn: 4,
    cost_usd: 0.2,
    tokens_in: 1000,
    tokens_out: 500,
    duration_ms: 1000,
    error: null,
    created_at: '2026-12-01T10:00:00.000Z',
    started_at: '2026-12-01T10:00:01.000Z',
    finished_at: '2026-12-01T10:01:00.000Z',
    dataset_hash: H('aaaaaaaa', '1'),
    config_hash: H('cccccccc', '1'),
    ...over,
  };
}
const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;

const CFG: EvalAgentConfig = {
  provider: 'openai',
  model: 'gpt-4.1',
  system_prompt: 'P',
  output_schema: null,
  strategy: 'single-pass',
  skills: [],
};
const res = (case_id: string, status: 'pass' | 'fail' | 'error', name = case_id): EvalRunResult => ({
  case_id,
  name,
  status,
  findings: [],
  dropped: [],
  tp: 0,
  fp: 0,
  fn: 0,
  invalid_citations: 0,
  expected: 0,
  got: 0,
  pass: status === 'pass',
  duration_ms: 1,
  tokens_in: 1,
  tokens_out: 1,
  cost_usd: null,
  error: status === 'error' ? 'boom' : null,
});
const detail = (over: Partial<RunDetailRecord> = {}): RunDetailRecord => ({
  ...run(),
  agent_config: CFG,
  results: [],
  ...over,
});

describe('AC-50 comparable runs', () => {
  it('AC-50 accepts two succeeded scope=all runs with no errors and the same dataset hash', () => {
    // all four conditions hold
    expect(isComparable(run(), run())).toEqual({ ok: true });
  });

  it('AC-50 compares the FULL dataset hash, not the 8-character label', () => {
    const a = run({ dataset_hash: H('aaaaaaaa', '1') });
    const b = run({ dataset_hash: H('aaaaaaaa', '2') });
    // same dataset_version prefix, different full hash
    expect(a.dataset_version).toBe(b.dataset_version);
    // the datasets differ
    expect(isComparable(a, b)).toEqual({ ok: false, reason: 'dataset_changed' });
  });

  it('AC-50 refuses when either run has errored cases', () => {
    // errors in the older run
    expect(isComparable(run(), run({ errored_cases: 1 }))).toEqual({ ok: false, reason: 'errors' });
    // errors in the newer run
    expect(isComparable(run({ errored_cases: 2 }), run())).toEqual({ ok: false, reason: 'errors' });
  });

  it('AC-50 reports no_previous when there is no earlier run', () => {
    // nothing to compare with
    expect(isComparable(run(), null)).toEqual({ ok: false, reason: 'no_previous' });
    expect(isComparable(run(), undefined)).toEqual({ ok: false, reason: 'no_previous' });
  });

  it('AC-50 refuses a single-case run and a run that did not succeed', () => {
    // scope 'case' is never comparable
    expect(isComparable(run(), run({ scope: 'case' })).ok).toBe(false);
    expect(isComparable(run({ scope: 'case' }), run()).ok).toBe(false);
    // failed and still-running runs are not comparable either
    expect(isComparable(run(), run({ status: 'failed' })).ok).toBe(false);
    expect(isComparable(run({ status: 'running' }), run()).ok).toBe(false);
  });
});

describe('AC-32 regression alert', () => {
  const prev = (over: Partial<RunSummaryRecord> = {}) => run({ agent_version: 6, ...over });
  const latest = (over: Partial<RunSummaryRecord> = {}) => run({ agent_version: 7, ...over });

  it('AC-32 fires at a drop of exactly 0.02 and stays quiet at 0.019', () => {
    // 0.50 -> 0.48 is a 0.02 drop in precision
    expect(computeAlert(latest({ precision: 0.48 }), prev({ precision: 0.5 }))).not.toBeNull();
    // 0.50 -> 0.481 is only 0.019
    expect(computeAlert(latest({ precision: 0.481 }), prev({ precision: 0.5 }))).toBeNull();
  });

  it('AC-32 names the metric and both run versions and states no cause', () => {
    const a = computeAlert(latest({ precision: 0.91 }), prev({ precision: 0.93 }))!;
    // only precision dropped
    expect(a.metrics).toEqual(['precision']);
    // the text mentions the metric and both versions
    expect(a.text.toLowerCase()).toContain('precision');
    expect(a.text).toContain('v7');
    expect(a.text).toContain('v6');
    // and does not claim a reason
    expect(a.text).not.toMatch(/because|due to|caused|result of/i);
  });

  it('AC-32 lists every metric that dropped by 0.02 or more', () => {
    const a = computeAlert(
      latest({ recall: 0.7, precision: 0.9, grounding_pass_rate: 0.9 }),
      prev({ recall: 0.8, precision: 0.9, grounding_pass_rate: 0.95 }),
    )!;
    // recall -0.10 and grounding -0.05 dropped; precision did not
    expect([...a.metrics].sort()).toEqual(['grounding_pass_rate', 'recall']);
  });

  it('AC-32 does not alert on improvements or on a null metric', () => {
    // everything went up
    expect(computeAlert(latest({ recall: 0.9, precision: 0.95, grounding_pass_rate: 1 }), prev())).toBeNull();
    // a metric that is null on either side is skipped, not treated as a drop
    expect(computeAlert(latest({ precision: null }), prev())).toBeNull();
    expect(computeAlert(latest(), prev({ recall: null }))).toBeNull();
  });
});

describe('AC-32 / AC-50 single-agent dashboard', () => {
  const agent = { id: 'ag1', name: 'Security Reviewer', cases_total: 20 };

  it('AC-50 diffs the latest succeeded scope=all run against the immediately preceding one, whatever the input order', () => {
    const r5 = run({ agent_version: 5, created_at: day(1), recall: 0.7 });
    const r6 = run({ agent_version: 6, created_at: day(2), recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94 });
    const single = run({ agent_version: 6, scope: 'case', created_at: day(3), recall: 0.1 });
    const failed = run({ agent_version: 6, status: 'failed', created_at: day(4), recall: null });
    const r7 = run({ agent_version: 7, created_at: day(5), recall: 0.82, precision: 0.91, grounding_pass_rate: 0.95 });
    const d = buildDashboard([r6, failed, r7, single, r5], agent);
    // current is the newest succeeded full run
    expect(d.current!.id).toBe(r7.id);
    // delta is against v6 (the case-scope and failed runs in between are skipped)
    expect(d.delta!.recall).toBeCloseTo(0.04, 10);
    expect(d.delta!.precision).toBeCloseTo(-0.02, 10);
    expect(d.delta!.grounding_pass_rate).toBeCloseTo(0.01, 10);
    // comparable, so no reason
    expect(d.delta_reason).toBeNull();
    // precision dipped 2 points: the alert is on
    expect(d.alert!.metrics).toEqual(['precision']);
  });

  it('AC-32 EC-24 hides delta and alert, with the reason, when the dataset changed', () => {
    const old = run({ created_at: day(1), precision: 0.99, dataset_hash: H('aaaaaaaa', '1') });
    const now = run({ created_at: day(2), precision: 0.5, dataset_hash: H('aaaaaaaa', '2') });
    const d = buildDashboard([old, now], agent);
    // a big drop, but across different datasets
    expect(d.delta).toBeNull();
    expect(d.alert).toBeNull();
    expect(d.delta_reason).toBe('dataset_changed');
  });

  it('AC-32 EC-24 hides delta and alert when either run had errors', () => {
    const old = run({ created_at: day(1) });
    const now = run({ created_at: day(2), errored_cases: 1, precision: 0.1 });
    const d = buildDashboard([old, now], agent);
    // errors make the comparison unreliable
    expect([d.delta, d.alert, d.delta_reason]).toEqual([null, null, 'errors']);
  });

  it('AC-32 reports no_previous for a single run and tolerates an empty history', () => {
    const only = buildDashboard([run()], agent);
    // one run: current set, nothing to diff
    expect(only.current).not.toBeNull();
    expect([only.delta, only.alert, only.delta_reason]).toEqual([null, null, 'no_previous']);
    const none = buildDashboard([], agent);
    // no runs at all: empty but well-formed
    expect([none.current, none.delta, none.alert, none.trend, none.recent_runs]).toEqual([null, null, null, [], []]);
  });

  it('AC-31 builds the trend chronologically from succeeded scope=all runs only, and recent runs newest first without case runs', () => {
    const a = run({ created_at: day(1), agent_version: 1 });
    const b = run({ created_at: day(3), agent_version: 3 });
    const failed = run({ created_at: day(4), status: 'failed' });
    const single = run({ created_at: day(5), scope: 'case' });
    const d = buildDashboard([b, single, a, failed], agent);
    // trend: oldest first, failed and case runs absent
    expect(d.trend.map((p) => p.agent_version)).toEqual([1, 3]);
    // recent runs never contain single-case runs and are newest first
    expect(d.recent_runs.some((r) => r.scope === 'case')).toBe(false);
    const times = d.recent_runs.map((r) => r.created_at);
    expect(times).toEqual([...times].sort().reverse());
  });

  it('AC-31 carries the agent name and case count through', () => {
    const d = buildDashboard([run()], agent);
    // identity of the dashboard
    expect([d.kind, d.agent_id, d.agent_name, d.cases_total]).toEqual(['agent', 'ag1', 'Security Reviewer', 20]);
  });
});

describe('AC-33 compare two runs', () => {
  it('AC-33 returns signed deltas b minus a, even for a worse run', () => {
    const a = detail({ recall: 0.8, precision: 0.9, grounding_pass_rate: 0.95, invalid_citations: 1, cost_usd: 0.2 });
    const b = detail({ recall: 0.6, precision: 0.95, grounding_pass_rate: 0.95, invalid_citations: 4, cost_usd: 0.25 });
    const c = buildCompare(a, b);
    // recall fell 0.2
    expect(c.deltas.recall).toBeCloseTo(-0.2, 10);
    // precision rose 0.05
    expect(c.deltas.precision).toBeCloseTo(0.05, 10);
    // an unchanged metric is 0
    expect(c.deltas.grounding_pass_rate).toBeCloseTo(0, 10);
    // invalid citations +3 and cost +0.05
    expect(c.deltas.invalid_citations).toBe(3);
    expect(c.deltas.cost_usd).toBeCloseTo(0.05, 10);
  });

  it('AC-33 gives a null delta when either side has no value for the metric', () => {
    const c = buildCompare(detail({ recall: null, cost_usd: null }), detail({ recall: 0.5, cost_usd: 0.1 }));
    // undefined minus a number is undefined, not the number
    expect(c.deltas.recall).toBeNull();
    expect(c.deltas.cost_usd).toBeNull();
  });

  it('AC-33 returns the runs, their configs and keeps the a / b order', () => {
    const a = detail({ agent_config: { ...CFG, system_prompt: 'old prompt', skills: [{ name: 's1', version: 1, body: 'x' }] } });
    const b = detail({ agent_config: { ...CFG, system_prompt: 'new prompt' } });
    const c = buildCompare(a, b);
    // a is a, b is b
    expect([c.a.id, c.b.id]).toEqual([a.id, b.id]);
    // both system prompts and skill lists are available for the diff
    expect(c.a_config.system_prompt).toBe('old prompt');
    expect(c.b_config.system_prompt).toBe('new prompt');
    expect(c.a_config.skills.map((s) => s.name)).toEqual(['s1']);
  });

  it('AC-33 EC-20 derives config_changed from the full config hash, not the 8-character label', () => {
    const a = detail({ config_hash: H('cccccccc', '1') });
    const same = detail({ config_hash: H('cccccccc', '1') });
    const differs = detail({ config_hash: H('cccccccc', '2') });
    // identical hash: unchanged
    expect(buildCompare(a, same).config_changed).toBe(false);
    // same label, different full hash: changed
    expect(buildCompare(a, differs).config_changed).toBe(true);
  });

  it('AC-33 lists per-case status for every case id of either run, with absent where missing', () => {
    const a = detail({ results: [res('c1', 'pass', 'one'), res('c2', 'fail', 'two')] });
    const b = detail({ results: [res('c1', 'pass', 'one'), res('c3', 'error', 'three')] });
    const per = buildCompare(a, b).per_case;
    const by = Object.fromEntries(per.map((p) => [p.case_id, [p.a, p.b]]));
    // c1 in both, c2 only in a, c3 only in b
    expect(by).toEqual({ c1: ['pass', 'pass'], c2: ['fail', 'absent'], c3: ['absent', 'error'] });
    // names are carried for display
    expect(per.find((p) => p.case_id === 'c3')!.name).toBe('three');
  });

  it('AC-33 EC-13 warns about dataset, scope and errors but still returns the deltas', () => {
    const a = detail({ recall: 0.8, dataset_hash: H('aaaaaaaa', '1'), scope: 'all', errored_cases: 1 });
    const b = detail({ recall: 0.9, dataset_hash: H('aaaaaaaa', '2'), scope: 'case', errored_cases: 2 });
    const c = buildCompare(a, b);
    // every applicable warning is present
    expect([...c.warnings].sort()).toEqual(['dataset_mismatch', 'errors_in_a', 'errors_in_b', 'scope_mismatch']);
    // deltas are there despite the warnings
    expect(c.deltas.recall).toBeCloseTo(0.1, 10);
  });

  it('AC-33 emits no warning for two comparable runs', () => {
    // nothing to warn about
    expect(buildCompare(detail(), detail()).warnings).toEqual([]);
  });

  it('AC-33 refuses runs of two different agents with 422 different_agents', () => {
    // one throw, carrying the stable code
    expect(() => buildCompare(detail({ agent_id: 'ag1' }), detail({ agent_id: 'ag2' }))).toThrowError(
      expect.objectContaining({ code: 'different_agents', statusCode: 422 }),
    );
  });
});
