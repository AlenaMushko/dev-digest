import { describe, it, expect } from 'vitest';
import type { MultiAgentRunStatus } from '@devdigest/shared';
import type { AgentRow } from '../src/db/rows.js';
import { MultiAgentRunService } from '../src/modules/multi-agent/service.js';
import type {
  AgentDirectory,
  LinkedReviewRuns,
  MultiAgentDeps,
  MultiAgentRunStore,
  StoredMultiRun,
} from '../src/modules/multi-agent/ports.js';
import {
  columnStatus,
  costSummary,
  elapsedMs,
  finalStatus,
  isValidIdempotencyKey,
  requestHash,
} from '../src/modules/multi-agent/domain/lifecycle.js';

/**
 * Multi-agent run service with fake ports: an in-memory store whose creation
 * transaction records open/close, a fake reviews service with a deferred
 * "background execution", and a logger spy. No database, no LLM.
 */

const WS = 'ws-1';
const PR = 'pr-1';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const MULTI = 'multi-1';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 5; i++) await tick();
}

type LinkedRow = {
  run_id: string;
  agent_id: string | null;
  agent_name: string | null;
  provider: string | null;
  model: string | null;
  status: string;
  started_at: string | null;
  error: string | null;
  verdict: string | null;
  score: number | null;
  summary: string | null;
  duration_ms: number | null;
  cost_usd: number | null;
  findings: never[];
};

function linkedRow(i: number, status: string, cost: number | null = null): LinkedRow {
  return {
    run_id: `run-${i}`,
    agent_id: i === 1 ? A1 : A2,
    agent_name: `Agent ${i}`,
    provider: 'openai',
    model: 'gpt-x',
    status,
    started_at: status === 'running' ? null : '2026-12-18T10:00:01.000Z',
    error: null,
    verdict: null,
    score: null,
    summary: null,
    duration_ms: null,
    cost_usd: cost,
    findings: [],
  };
}

const agentRow = (id: string, name: string) =>
  ({ id, workspaceId: WS, name, provider: 'openai', model: 'gpt-x', enabled: true, version: 1 }) as unknown as AgentRow;

interface WorldOpts {
  /** statuses (and optional cost) of the linked agent runs, in request order */
  linked?: { status: string; cost?: number | null }[];
  /** store already holds a running multi run (for service.finalize / get) */
  existingStatus?: MultiAgentRunStatus;
}

function world(opts: WorldOpts = {}) {
  const log: string[] = [];
  let txOpen = false;
  const note = (e: string) => log.push(txOpen ? `${e} [in-tx]` : e);
  const logCalls: string[] = [];
  const sink = (obj: unknown, msg?: string) => logCalls.push(JSON.stringify({ obj, msg }));
  const logger = { info: sink, warn: sink, error: sink, debug: sink };

  const rows: LinkedRow[] = (opts.linked ?? [{ status: 'running' }, { status: 'running' }]).map((l, i) =>
    linkedRow(i + 1, l.status, l.cost ?? null),
  );
  const runs = new Map<string, StoredMultiRun>();
  const stored = (status: MultiAgentRunStatus): StoredMultiRun => ({
    id: MULTI,
    workspaceId: WS,
    prId: PR,
    status,
    agentCount: rows.length,
    concurrencyLimit: 4,
    idempotencyKey: null,
    requestHash: null,
    createdAt: new Date('2026-12-18T09:59:00.000Z'),
    completedAt: null,
    recoveredAt: null,
  });
  if (opts.existingStatus) runs.set(MULTI, stored(opts.existingStatus));

  const finalizeCalls: { id: string; status: MultiAgentRunStatus; completedAt: Date }[] = [];
  const createFails: { error?: Error } = {};

  const store: MultiAgentRunStore = {
    async findByIdempotencyKey() {
      note('store.findByIdempotencyKey');
      return null;
    },
    async findRunningForPull() {
      note('store.findRunningForPull');
      return null;
    },
    async createWithChildren(input) {
      note('store.createWithChildren');
      txOpen = true;
      log.push('tx:open');
      await tick(); // the transaction is open across an async gap
      if (createFails.error) {
        txOpen = false;
        log.push('tx:rollback');
        throw createFails.error;
      }
      const run = { ...stored('running'), agentCount: input.agents.length, concurrencyLimit: input.concurrencyLimit };
      runs.set(MULTI, run);
      txOpen = false;
      log.push('tx:close');
      return { multiRun: run, runIds: input.agents.map((_, i) => `run-${i + 1}`) };
    },
    async getById(_ws, id) {
      note('store.getById');
      return runs.get(id) ?? null;
    },
    async listForPull() {
      note('store.listForPull');
      return [...runs.values()];
    },
    async finalize(id, status, completedAt) {
      note('store.finalize');
      finalizeCalls.push({ id, status, completedAt });
      const r = runs.get(id);
      if (!r || r.status !== 'running') return false;
      runs.set(id, { ...r, status, completedAt });
      return true;
    },
    async listRunning() {
      note('store.listRunning');
      return [...runs.values()].filter((r) => r.status === 'running');
    },
    async markRecovered() {
      note('store.markRecovered');
      return true;
    },
  };

  const exec: { resolve: () => void; reject: (e: Error) => void; started: boolean; txOpenAtStart: boolean | null } = {
    resolve: () => undefined,
    reject: () => undefined,
    started: false,
    txOpenAtStart: null,
  };
  const failRunningCalls: { id: string; message: string }[] = [];

  const reviews: LinkedReviewRuns = {
    executeLinkedRuns() {
      note('reviews.executeLinkedRuns');
      log.push('exec:start');
      exec.started = true;
      exec.txOpenAtStart = txOpen;
      return new Promise<void>((resolve, reject) => {
        exec.resolve = resolve;
        exec.reject = reject;
      });
    },
    async linkedRuns() {
      note('reviews.linkedRuns');
      return rows.map((r) => ({ ...r }));
    },
    async findingAttribution() {
      note('reviews.findingAttribution');
      return [];
    },
    async failRunningLinkedRuns(id, message) {
      note('reviews.failRunningLinkedRuns');
      failRunningCalls.push({ id, message });
      let n = 0;
      for (const r of rows) {
        if (r.status === 'running') {
          r.status = 'failed';
          n++;
        }
      }
      return n;
    },
    async runHistory() {
      note('reviews.runHistory');
      return [];
    },
    async pullSummary(_ws, prId) {
      note('reviews.pullSummary');
      return { id: prId, number: 7 };
    },
  };

  const agents: AgentDirectory = {
    async list() {
      note('agents.list');
      return [agentRow(A1, 'Agent 1'), agentRow(A2, 'Agent 2')];
    },
  };

  const deps: MultiAgentDeps = {
    store,
    reviews,
    agents,
    limits: { perRun: 4, global: 8 },
    now: () => NOW,
    logger,
  };
  const service = new MultiAgentRunService(deps);
  return { service, log, logCalls, logger, exec, finalizeCalls, failRunningCalls, createFails, rows };
}

/** Launch and report whether launch() resolved WITHOUT waiting for the background execution. */
async function launchOnce(w: ReturnType<typeof world>) {
  let result: Awaited<ReturnType<MultiAgentRunService['launch']>> | undefined;
  let error: unknown;
  const p = w.service.launch(WS, PR, { agent_ids: [A1, A2] }, undefined, w.logger).then(
    (r) => {
      result = r;
    },
    (e) => {
      error = e;
    },
  );
  await settle();
  return { get result() { return result; }, get error() { return error; }, settled: p };
}

describe('launch: transaction and background execution', () => {
  it('AC-69 AC-115 NFR-10 execution starts only after the creation transaction committed and holds no transaction', async () => {
    const w = world();
    const l = await launchOnce(w);
    // launch resolved with a running run although the background execution is still pending
    expect(l.error).toBeUndefined();
    expect(l.result?.status).toBe('running');
    // the transaction opened, closed, and only then the execution started
    expect(w.log.filter((e) => e.startsWith('tx:') || e === 'exec:start')).toEqual(['tx:open', 'tx:close', 'exec:start']);
    // the execution (where LLM calls happen) saw no open transaction
    expect(w.exec.txOpenAtStart).toBe(false);
    // inside the transaction nothing but the insert call itself happened (no lookup, no execution, no read)
    expect(w.log.filter((e) => e.endsWith('[in-tx]'))).toEqual([]);
  });

  it('AC-68 AC-69 a failing creation transaction starts no execution and surfaces the error', async () => {
    const w = world();
    w.createFails.error = new Error('connection lost');
    const l = await launchOnce(w);
    // the launch fails (the whole request is rolled back)
    expect(l.error).toBeInstanceOf(Error);
    // no background execution was started
    expect(w.exec.started).toBe(false);
    // no result was produced
    expect(l.result).toBeUndefined();
  });
});

describe('finalization and failure of background execution', () => {
  it('AC-17 a throwing background execution fails the still-running agent runs and finalizes by the status rules', async () => {
    const w = world({ linked: [{ status: 'done', cost: 0.05 }, { status: 'running' }] });
    await launchOnce(w);
    w.exec.reject(new Error('worker crashed: sk-SECRETKEY1234567890abcdef'));
    await settle();
    // the running agent run was marked failed once, for this multi run
    expect(w.failRunningCalls).toHaveLength(1);
    expect(w.failRunningCalls[0]!.id).toBe(MULTI);
    expect(typeof w.failRunningCalls[0]!.message).toBe('string');
    // one done + one failed → partial, finalized exactly once
    expect(w.finalizeCalls.map((c) => [c.id, c.status])).toEqual([[MULTI, 'partial']]);
  });

  it('AC-17 when nothing was done the failed execution finalizes the run as failed', async () => {
    const w = world({ linked: [{ status: 'running' }, { status: 'running' }] });
    await launchOnce(w);
    w.exec.reject(new Error('boom'));
    await settle();
    // both runs were failed and no run is done → failed
    expect(w.finalizeCalls.map((c) => c.status)).toEqual(['failed']);
  });

  it('AC-17 NFR-5 the log never carries the raw provider error text', async () => {
    const w = world({ linked: [{ status: 'running' }, { status: 'running' }] });
    await launchOnce(w);
    w.exec.reject(new Error('worker crashed: sk-SECRETKEY1234567890abcdef'));
    await settle();
    // the raw error (and its secret) is not logged
    expect(w.logCalls.some((c) => c.includes('SECRETKEY'))).toBe(false);
  });

  it('AC-16 when the execution ends the run is finalized with completed_at = now', async () => {
    const w = world({ linked: [{ status: 'done', cost: 0.01 }, { status: 'done', cost: 0.02 }] });
    await launchOnce(w);
    w.exec.resolve();
    await settle();
    // finalized once, done, stamped with the service clock
    expect(w.finalizeCalls).toHaveLength(1);
    expect(w.finalizeCalls[0]!.status).toBe('done');
    expect(w.finalizeCalls[0]!.completedAt.toISOString()).toBe(NOW.toISOString());
  });

  it('AC-16 NFR-5 logs exactly one start line and one finalization line per run, without secrets or titles', async () => {
    const full = world({ linked: [{ status: 'done', cost: 0.01 }, { status: 'done', cost: 0.02 }] });
    await launchOnce(full);
    // the launch wrote exactly one (start) line
    expect(full.logCalls).toHaveLength(1);
    full.exec.resolve();
    await settle();
    // finalization added exactly one line
    expect(full.logCalls).toHaveLength(2);
    // the finalization line names the final status
    expect(full.logCalls[1]).toContain('done');

    const partial = world({ linked: [{ status: 'done', cost: 0.01 }, { status: 'failed' }] });
    await launchOnce(partial);
    partial.exec.resolve();
    await settle();
    // a partial run also logs one start and one finalization line
    expect(partial.logCalls).toHaveLength(2);
    expect(partial.logCalls[1]).toContain('partial');
    // no log line carries a key-shaped value
    expect([...full.logCalls, ...partial.logCalls].some((c) => /sk-[A-Za-z0-9]{8}/.test(c))).toBe(false);
  });

  it.each([
    [['done', 'done'], 'done'],
    [['done', 'failed'], 'partial'],
    [['done', 'cancelled'], 'partial'],
    [['done', 'failed', 'cancelled'], 'partial'],
    [['failed', 'cancelled'], 'failed'],
    [['failed', 'failed'], 'failed'],
    [['cancelled'], 'failed'],
  ] as [string[], string][])('AC-126 AC-16 service.finalize on %j sets status %s and completed_at', async (statuses, expected) => {
    const w = world({ linked: statuses.map((status) => ({ status })), existingStatus: 'running' });
    await w.service.finalize(MULTI);
    // the final status follows the all-done / some-done / none-done rule
    expect(w.finalizeCalls.map((c) => c.status)).toEqual([expected]);
    // completed_at is the current time
    expect(w.finalizeCalls[0]!.completedAt.toISOString()).toBe(NOW.toISOString());
  });

  it('AC-16 finalize does nothing while an agent run is still running', async () => {
    const w = world({ linked: [{ status: 'done' }, { status: 'running' }], existingStatus: 'running' });
    await w.service.finalize(MULTI);
    // the run is not complete, so it is not finalized
    expect(w.finalizeCalls).toEqual([]);
  });

  it.each([
    [['done', 'done'], 'done'],
    [['done', 'failed'], 'partial'],
    [['done', 'cancelled'], 'partial'],
    [['failed', 'cancelled'], 'failed'],
  ] as [string[], string][])('AC-126 finalStatus(%j) is %s', (statuses, expected) => {
    // pure status rule: every done → done, at least one done and one not → partial, none done → failed
    expect(finalStatus(statuses)).toBe(expected);
  });
});

describe('cost reporting', () => {
  it.each([
    { name: 'complete', runs: [{ status: 'done', cost: 0.05 }, { status: 'done', cost: 0.03 }], total: 0.08, cs: 'complete', known: 2 },
    { name: 'partial (a failed run has no cost)', runs: [{ status: 'done', cost: 0.05 }, { status: 'failed', cost: null }], total: 0.05, cs: 'partial', known: 1 },
    { name: 'partial (a run is still running)', runs: [{ status: 'done', cost: 0.05 }, { status: 'running', cost: null }], total: 0.05, cs: 'partial', known: 1 },
    { name: 'partial (a done run has an unknown cost)', runs: [{ status: 'done', cost: 0.05 }, { status: 'done', cost: null }], total: 0.05, cs: 'partial', known: 1 },
    { name: 'unknown', runs: [{ status: 'failed', cost: null }, { status: 'cancelled', cost: null }], total: null, cs: 'unknown', known: 0 },
  ])('AC-86 AC-128 service.get reports cost $name', async ({ runs, total, cs, known }) => {
    const w = world({ linked: runs.map((r) => ({ status: r.status, cost: r.cost })), existingStatus: 'running' });
    const run = await w.service.get(WS, MULTI);
    // cost_status follows the complete / partial / unknown rule
    expect(run.cost_status).toBe(cs);
    // the count of runs with a known cost
    expect(run.cost_known_count).toBe(known);
    // the total is the sum of the known costs, or null when none is known
    if (total === null) expect(run.total_cost_usd).toBeNull();
    else expect(run.total_cost_usd).toBeCloseTo(total, 10);
  });

  it('AC-86 costSummary applies the same rule as a pure function', () => {
    // complete: every run terminal with a cost
    expect(costSummary([{ status: 'done', cost_usd: 0.05 }, { status: 'done', cost_usd: 0.03 }])).toMatchObject({
      cost_status: 'complete',
      cost_known_count: 2,
    });
    // unknown: no run has a cost
    expect(costSummary([{ status: 'failed', cost_usd: null }, { status: 'running', cost_usd: null }])).toEqual({
      total_cost_usd: null,
      cost_status: 'unknown',
      cost_known_count: 0,
    });
    // partial: some cost known, one run unknown
    expect(costSummary([{ status: 'done', cost_usd: 0.05 }, { status: 'failed', cost_usd: null }])).toMatchObject({
      cost_status: 'partial',
      cost_known_count: 1,
    });
    // a known cost on a run that is not terminal yet cannot make the status complete
    expect(costSummary([{ status: 'done', cost_usd: 0.05 }, { status: 'running', cost_usd: 0.01 }]).cost_status).toBe('partial');
  });
});

describe('lifecycle helpers', () => {
  it('AC-120 a stored running run is queued until started_at is set', () => {
    // running without started_at → still waiting for a slot
    expect(columnStatus('running', null)).toBe('queued');
    // running with started_at → executing
    expect(columnStatus('running', '2026-12-18T10:00:01.000Z')).toBe('running');
    // terminal statuses pass through
    expect(['done', 'failed', 'cancelled'].map((s) => columnStatus(s, null))).toEqual(['done', 'failed', 'cancelled']);
  });

  it('AC-129 elapsed_ms is completed_at minus ran_at, and null while running or when recovered', () => {
    const ran = new Date('2026-12-18T10:00:00.000Z');
    // completed 90.5 s after it started
    expect(elapsedMs(ran, new Date('2026-12-18T10:01:30.500Z'), null)).toBe(90_500);
    // still running → unknown
    expect(elapsedMs(ran, null, null)).toBeNull();
    // recovered after a restart → unknown
    expect(elapsedMs(ran, null, new Date('2026-12-18T10:05:00.000Z'))).toBeNull();
  });

  it.each([
    ['', false],
    ['a'.repeat(129), false],
    ['a b', false],
    ['abc.def', false],
    ['kéy', false],
    ['a'.repeat(128), true],
    ['a', true],
    ['Abc_123-xyz', true],
  ])('AC-72 isValidIdempotencyKey(%j) is %s', (key, ok) => {
    // 1-128 characters of [A-Za-z0-9_-] only
    expect(isValidIdempotencyKey(key)).toBe(ok);
  });

  it('AC-71 the request hash is stable and changes with the PR or with the agent ids or their order', () => {
    // the same request hashes the same
    expect(requestHash('pr-1', [A1, A2])).toBe(requestHash('pr-1', [A1, A2]));
    // another PR gives another hash
    expect(requestHash('pr-2', [A1, A2])).not.toBe(requestHash('pr-1', [A1, A2]));
    // another agent set gives another hash
    expect(requestHash('pr-1', [A1])).not.toBe(requestHash('pr-1', [A1, A2]));
    // request order matters
    expect(requestHash('pr-1', [A2, A1])).not.toBe(requestHash('pr-1', [A1, A2]));
  });
});
