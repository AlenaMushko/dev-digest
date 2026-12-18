import { describe, it, expect } from 'vitest';
import {
  assertIsolated,
  cleanupAgent,
  cleanupLeftovers,
  runSensitivity,
  type SensitivityOps,
} from '../scripts/eval-sensitivity.js';
import {
  MARK_IN_PROGRESS,
  MARK_PENDING_EVIDENCE,
  STALE_AFTER_MS,
  isInconclusive,
  renderReport,
  type LeftoverAgent,
  type VariantMetrics,
} from '../src/modules/eval/sensitivity-prompts.js';

const NOW = new Date('2026-12-13T12:00:00Z');
const M = (recall: number | null, precision: number | null, grounding: number | null): VariantMetrics => ({
  recall,
  precision,
  grounding_pass_rate: grounding,
});
const old = new Date(NOW.getTime() - STALE_AFTER_MS - 1000);

/** Fake ops: scripted metrics per run; records every prompt written. */
function fake(metrics: VariantMetrics[], leftovers: LeftoverAgent[] = []) {
  const calls = { partial: '' as string, created: 0, prompts: [] as { id: string; prompt: string }[], deleted: [] as string[], report: '' as string, pending: [] as string[] };
  let run = 0;
  let exists = false;
  const ops: SensitivityOps = {
    now: () => NOW,
    log: () => {},
    listLeftovers: async () => leftovers,
    deleteAgent: async (id) => void calls.deleted.push(id),
    createThrowaway: async () => (calls.created++, { agentId: 'eval-sensitivity-agent', cases: 9, prompt: 'ORIGINAL' }),
    setPrompt: async (id, prompt) => void calls.prompts.push({ id, prompt }),
    runAll: async () => ({
      status: 'succeeded',
      ...metrics[run++]!,
      invalid_citations: 0,
      cost_usd: 0.1,
      model: 'm',
      config_version: 'c',
      dataset_version: 'd',
    }),
    markPendingEvidence: async (id) => void calls.pending.push(id),
    reportExists: async () => exists,
    writeReport: async (md) => void (calls.report = md),
    writePartial: async (md) => void (calls.partial = md),
  };
  return { ops, calls, runs: () => run, setExists: (v: boolean) => void (exists = v) };
}

describe('AC-44 isolation guard', () => {
  const ok = { nodeEnv: 'development', databaseUrl: 'postgres://u:p@localhost:5432/devdigest', confirmed: true };
  it('AC-44 refuses without the explicit flag', () => {
    expect(() => assertIsolated({ ...ok, confirmed: false })).toThrow(/confirm-isolated/);
  });
  it('AC-44 refuses in production and for a remote database', () => {
    expect(() => assertIsolated({ ...ok, nodeEnv: 'production' })).toThrow(/production/);
    expect(() => assertIsolated({ ...ok, databaseUrl: 'postgres://u:p@db.example.com/x' })).toThrow(/not local/);
  });
  it('AC-44 accepts a local development database', () => {
    expect(() => assertIsolated(ok)).not.toThrow();
  });
});

describe('AC-44 run', () => {
  it('AC-44 runs baseline, changed and bad on the throw-away agent only, then restores the prompt', async () => {
    const f = fake([M(0.8, 0.9, 0.95), M(0.85, 0.9, 0.95), M(0.2, 0.5, 0.95)]);
    const r = await runSensitivity(f.ops);
    expect(r.rows.map((x) => x.variant)).toEqual(['baseline', 'changed', 'bad']);
    // every write targets the throw-away agent; the last one restores the original prompt
    expect(new Set(f.calls.prompts.map((p) => p.id))).toEqual(new Set(['eval-sensitivity-agent']));
    expect(f.calls.prompts.at(-1)?.prompt).toBe('ORIGINAL');
    expect(f.calls.pending).toEqual(['eval-sensitivity-agent']);
    expect(f.calls.report).toMatch(/\| baseline \|/);
  });

  it('AC-44 runs a second baseline when the outcome is inconclusive', async () => {
    const f = fake([M(0.8, 0.9, 0.95), M(0.8, 0.9, 0.95), M(0.8, 0.9, 0.95), M(0.78, 0.9, 0.95)]);
    const r = await runSensitivity(f.ops);
    expect(r.rows.map((x) => x.variant)).toEqual(['baseline', 'changed', 'bad', 'baseline 2']);
    expect(f.calls.report).toMatch(/\| baseline 2 \|/);
    expect(f.calls.report).toMatch(/run-to-run difference/);
  });

  it('AC-44 restores the prompt and writes no report when a run fails', async () => {
    const f = fake([M(0.8, 0.9, 0.95)]);
    const failing = { ...f.ops, runAll: async () => { throw new Error('provider down'); } };
    await expect(runSensitivity(failing)).rejects.toThrow('provider down');
    expect(f.calls.prompts.at(-1)?.prompt).toBe('ORIGINAL');
    expect(f.calls.report).toBe('');
    expect(f.calls.pending).toEqual([]);
  });

  it('M-2 refuses to overwrite the recorded report before creating or paying for anything, unless forced', async () => {
    const f = fake([M(0.8, 0.9, 0.95), M(0.85, 0.9, 0.95), M(0.2, 0.5, 0.95)]);
    f.setExists(true);
    await expect(runSensitivity(f.ops)).rejects.toThrow(/--force/);
    expect(f.calls.created).toBe(0);
    expect(f.runs()).toBe(0);
    await runSensitivity(f.ops, { force: true });
    expect(f.calls.report).toMatch(/\| bad \|/);
  });

  it('M-2 keeps the rows of finished variants in a partial file when a later variant fails', async () => {
    const f = fake([M(0.8, 0.9, 0.95)]);
    let n = 0;
    const flaky = { ...f.ops, runAll: async () => { if (n++ === 1) throw new Error('provider down'); return f.ops.runAll('x'); } };
    await expect(runSensitivity(flaky)).rejects.toThrow('provider down');
    expect(f.calls.partial).toMatch(/\| baseline \|/);
    expect(f.calls.report).toBe('');
  });

  it('M-2 writes the partial file after each finished variant, before the next one starts', async () => {
    const f = fake([M(0.8, 0.9, 0.95), M(0.7, 0.9, 0.95), M(0.2, 0.9, 0.95)]);
    const seen: string[] = [];
    let n = 0;
    const spy = { ...f.ops, runAll: async () => { seen.push(f.calls.partial); return n++ < 3 ? f.ops.runAll('x') : Promise.reject(new Error('x')); } };
    await runSensitivity(spy);
    expect(seen[0]).toBe('');
    expect(seen[1]).toMatch(/\| baseline \|/);
    expect(seen[2]).toMatch(/\| changed \|/);
  });

  it('M-2 interruption stops waiting, keeps finished rows, restores the prompt and leaves the agent alone', async () => {
    const f = fake([M(0.8, 0.9, 0.95)]);
    const ac = new AbortController();
    let n = 0;
    const hang = { ...f.ops, runAll: async () => (n++ === 0 ? f.ops.runAll('x') : new Promise<never>(() => ac.abort())) };
    await expect(runSensitivity(hang, { signal: ac.signal })).rejects.toThrow(/Interrupted/);
    expect(f.calls.partial).toMatch(/\| baseline \|/);
    expect(f.calls.prompts.at(-1)!.prompt).toBe('ORIGINAL');
    expect(f.calls.deleted).toEqual([]);
  });

  it('AC-44 treats a non-succeeded variant as an error', async () => {
    const f = fake([M(0.8, 0.9, 0.95)]);
    const errored = { ...f.ops, runAll: async () => ({ status: 'failed', ...M(null, null, null), invalid_citations: 0, cost_usd: null, model: 'm', config_version: 'c', dataset_version: 'd' }) };
    await expect(runSensitivity(errored)).rejects.toThrow(/failed/);
  });
});

describe('AC-44 leftovers and cleanup', () => {
  const agent = (over: Partial<LeftoverAgent>): LeftoverAgent => ({
    id: 'a', name: 'eval-sensitivity-1', description: MARK_IN_PROGRESS, createdAt: old, hasActiveRun: false, ...over,
  });

  it('AC-44 reaps only stale, idle, in-progress throw-away agents at startup', async () => {
    const f = fake([], [
      agent({ id: 'stale' }),
      agent({ id: 'fresh', createdAt: new Date(NOW.getTime() - 1000) }),
      agent({ id: 'busy', hasActiveRun: true }),
      agent({ id: 'evidence', description: MARK_PENDING_EVIDENCE }),
      agent({ id: 'user', name: 'Security Reviewer' }),
    ]);
    expect(await cleanupLeftovers(f.ops)).toEqual(['stale']);
    expect(f.calls.deleted).toEqual(['stale']);
  });

  it('AC-44 --cleanup deletes only a listed throw-away agent without an active run', async () => {
    const f = fake([], [agent({ id: 'x', description: MARK_PENDING_EVIDENCE }), agent({ id: 'busy', hasActiveRun: true })]);
    await cleanupAgent(f.ops, 'x');
    expect(f.calls.deleted).toEqual(['x']);
    await expect(cleanupAgent(f.ops, 'busy')).rejects.toThrow(/active run/);
    await expect(cleanupAgent(f.ops, 'someone-elses-agent')).rejects.toThrow(/nothing deleted/);
    expect(f.calls.deleted).toEqual(['x']);
  });
});

describe('AC-44 inconclusive rule and report', () => {
  it('AC-44 is conclusive only when bad is lower and changed differs', () => {
    expect(isInconclusive(M(0.8, 0.9, 1), M(0.7, 0.9, 1), M(0.1, 0.9, 1))).toBe(false);
    expect(isInconclusive(M(0.8, 0.9, 1), M(0.8, 0.9, 1), M(0.1, 0.9, 1))).toBe(true);
    expect(isInconclusive(M(0.8, 0.9, 1), M(0.7, 0.9, 1), M(0.9, 0.95, 1))).toBe(true);
  });

  it('AC-44 renders the table the AC-45 judge parses', () => {
    const md = renderReport(
      [{ variant: 'baseline', recall: 0.8, precision: null, grounding_pass_rate: 0.95, invalid_citations: 1, cost_usd: 0.2, model: 'm', config_version: 'c', dataset_version: 'd' }],
      { generatedAt: NOW.toISOString(), agentId: 'a', cases: 9 },
    );
    expect(md).toMatch(/\| Variant \| Recall \| Precision \| Grounding pass rate \|/);
    expect(md).toMatch(/\| baseline \| 80% \| — \| 95% \| 1 \| \$0\.20 \| m \| c \| d \|/);
  });
});
