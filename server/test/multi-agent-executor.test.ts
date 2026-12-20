import { describe, it, expect, afterEach, vi } from 'vitest';
import PQueue from 'p-queue';
import type { RunTrace } from '@devdigest/shared';
import { MockGitClient } from '../src/adapters/mocks.js';
import { RunBus } from '../src/platform/sse.js';
import type { Container } from '../src/platform/container.js';
import type { AgentRow, PullRow } from '../src/db/rows.js';
import { ReviewRunExecutor, type ExecuteRunsOptions } from '../src/modules/reviews/run-executor.js';
import type { ReviewRepository } from '../src/modules/reviews/repository.js';
import type { AgentSlotQueue, PrIntentProvider } from '../src/modules/reviews/ports.js';

/**
 * Executor behaviour under per-run (L) and process (G) limits, with fakes only.
 *
 * The fake LLM returns DEFERRED promises: a call stays in flight until the test
 * releases it, and in-flight counters record the maximum number of agents that
 * were active at once. No sleeps: `settle()` only yields the event loop so every
 * ready promise continuation runs before the test looks at the state.
 *
 * Naming: agent `A` of run tag `r1` has runId `r1:A`, provider `prov-r1:A`,
 * model `r1:A`, so every observation can be traced back to one agent.
 */

const REVIEW = { verdict: 'comment', summary: 'ok', score: 90, findings: [] };
const QUEUED_MSG = 'Queued — waiting for a free slot';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 5; i++) await tick();
}

type Pending = { model: string; resolve: () => void; reject: (e: Error) => void };

class DeferredLLM {
  readonly id = 'openai' as const;
  pending: Pending[] = [];
  inFlight = 0;
  maxInFlight = 0;
  readonly maxByTag = new Map<string, number>();
  private byTag = new Map<string, number>();
  readonly startOrder: string[] = [];
  readonly userMessages: string[] = [];
  constructor(private events: string[]) {}

  async listModels() {
    return [];
  }
  async complete(): Promise<never> {
    throw new Error('complete() is not used by the executor');
  }
  async embed() {
    return [];
  }
  completeStructured(req: { model: string; schema: { parse(x: unknown): unknown }; messages: { role: string; content: string }[] }) {
    const tag = req.model.split(':')[0]!;
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const n = (this.byTag.get(tag) ?? 0) + 1;
    this.byTag.set(tag, n);
    this.maxByTag.set(tag, Math.max(this.maxByTag.get(tag) ?? 0, n));
    this.startOrder.push(req.model);
    this.events.push(`llm-start:${req.model}`);
    const user = req.messages.find((m) => m.role === 'user');
    if (user) this.userMessages.push(user.content);
    return new Promise<unknown>((resolve, reject) => {
      const end = () => {
        this.inFlight--;
        this.byTag.set(tag, (this.byTag.get(tag) ?? 1) - 1);
        this.pending = this.pending.filter((p) => p.model !== req.model);
        this.events.push(`llm-end:${req.model}`);
      };
      this.pending.push({
        model: req.model,
        resolve: () => {
          end();
          resolve({
            data: req.schema.parse(REVIEW),
            model: req.model,
            tokensIn: 10,
            tokensOut: 5,
            costUsd: 0.01,
            raw: JSON.stringify(REVIEW),
            attempts: 1,
          });
        },
        reject: (e) => {
          end();
          reject(e);
        },
      });
    });
  }
  release(model: string) {
    this.pending.find((p) => p.model === model)!.resolve();
  }
  fail(model: string, err: Error) {
    this.pending.find((p) => p.model === model)!.reject(err);
  }
}

class FakeRepo {
  /** runId -> stored agent_runs.status */
  status = new Map<string, string>();
  costs = new Map<string, number | null | undefined>();
  errors = new Map<string, string | null | undefined>();
  started: { runId: string; at: Date }[] = [];
  reviewRuns: string[] = [];
  traces = new Map<string, RunTrace[]>();
  constructor(private events: string[]) {}

  async getPrFilesWithRevision() {
    return { filesHeadSha: null, files: [] };
  }
  async insertReviewWithFindings(v: { runId: string }) {
    this.reviewRuns.push(v.runId);
    return { review: { id: `rv-${v.runId}` }, findings: [] };
  }
  async markReviewed() {}
  async markRunStarted(runId: string, at: Date) {
    this.events.push(`started:${runId}`);
    this.started.push({ runId, at });
  }
  async getRunStatus(runId: string) {
    return this.status.get(runId) ?? null;
  }
  async completeAgentRun(
    runId: string,
    v: { status: string; costUsd?: number | null; error?: string | null },
    opts?: { onlyIfRunning?: boolean },
  ) {
    // mirrors the repository contract (AC-125): a guarded write never overwrites a terminal status
    if (opts?.onlyIfRunning && this.status.get(runId) !== 'running') return;
    this.status.set(runId, v.status);
    this.costs.set(runId, v.costUsd);
    this.errors.set(runId, v.error);
  }
  async saveRunTrace(runId: string, trace: RunTrace) {
    this.traces.set(runId, [...(this.traces.get(runId) ?? []), trace]);
  }
}

const REPO_ROW = { id: 'repo-1', owner: 'acme', name: 'api' } as never;
const pullFor = (tag: string) =>
  ({ id: `pr-${tag}`, repoId: 'repo-1', number: 1, title: 'T', base: 'main', headSha: 'h1', body: null }) as unknown as PullRow;

function agentRow(tag: string, name: string): AgentRow {
  return {
    id: `ag-${tag}-${name}`,
    name,
    provider: `prov-${tag}:${name}`,
    model: `${tag}:${name}`,
    systemPrompt: `You are ${name}.`,
    strategy: 'single-pass',
    ciFailOn: 'critical',
    repoIntel: false,
    version: 1,
  } as unknown as AgentRow;
}

class CountingGit extends MockGitClient {
  diffCalls = 0;
  override async diff() {
    this.diffCalls++;
    return super.diff();
  }
}

function world(opts: { intent?: PrIntentProvider } = {}) {
  const events: string[] = [];
  const bus = new RunBus();
  const llm = new DeferredLLM(events);
  const git = new CountingGit();
  const repo = new FakeRepo(events);
  const container = {
    llm: async (provider: string) => {
      events.push(`resolve:${provider}`);
      return llm;
    },
    git,
    runBus: bus,
    config: { promptLogVerbose: false },
  } as unknown as Container;
  const executor = new ReviewRunExecutor(
    container,
    repo as unknown as ReviewRepository,
    {} as Container['agentsRepo'],
    { loadPromptSkills: async () => [] },
    opts.intent,
  );
  return { events, bus, llm, git, repo, executor };
}
type World = ReturnType<typeof world>;

/** Start one linked run: `names` are the agents, in request order. Not awaited. */
function launch(
  w: World,
  tag: string,
  names: string[],
  limits: { perRunLimit: number; slots: PQueue },
  logger?: Parameters<ReviewRunExecutor['executeRuns']>[4],
) {
  const jobs = names.map((n) => ({ agent: agentRow(tag, n), runId: `${tag}:${n}` }));
  for (const j of jobs) w.repo.status.set(j.runId, 'running');
  const opts: ExecuteRunsOptions = {
    multiAgentRunId: `multi-${tag}`,
    perRunLimit: limits.perRunLimit,
    processSlots: limits.slots as unknown as AgentSlotQueue,
  };
  const done = w.executor.executeRuns('ws-1', pullFor(tag), REPO_ROW, jobs, logger, opts);
  return { jobs, done };
}

/** Release pending LLM calls oldest-first until every given run has settled. */
async function drain(w: World, dones: Promise<unknown>[], failing: Record<string, Error> = {}) {
  let finished = false;
  void Promise.all(dones).then(() => {
    finished = true;
  });
  for (let i = 0; i < 400 && !finished; i++) {
    await settle();
    const next = w.llm.pending[0];
    if (next) {
      const err = failing[next.model];
      if (err) w.llm.fail(next.model, err);
      else w.llm.release(next.model);
    }
  }
  await settle();
  if (!finished) throw new Error('executor did not settle (a hang in the code under test)');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('per-run limit L (AC-9, AC-117, NFR-1)', () => {
  it('AC-9 NFR-1 the maximum of active agents equals min(L, N) for L=1/N=3, L=4/N=8 and L=4/N=2', async () => {
    const observed: { L: number; N: number; max: number; statuses: (string | undefined)[] }[] = [];
    for (const { L, N } of [
      { L: 1, N: 3 },
      { L: 4, N: 8 },
      { L: 4, N: 2 },
    ]) {
      const w = world();
      const names = Array.from({ length: N }, (_, i) => `A${i + 1}`);
      const { done, jobs } = launch(w, 'r1', names, { perRunLimit: L, slots: new PQueue({ concurrency: 8 }) });
      await drain(w, [done]);
      observed.push({ L, N, max: w.llm.maxInFlight, statuses: jobs.map((j) => w.repo.status.get(j.runId)) });
    }
    // never more than L at once and the limit is actually used (parallel, not sequential)
    expect(observed.map((o) => [o.L, o.N, o.max])).toEqual([
      [1, 3, 1],
      [4, 8, 4],
      [4, 2, 2],
    ]);
    // every agent of every case still finished
    expect(observed.every((o) => o.statuses.every((st) => st === 'done'))).toBe(true);
  });

  it('AC-117 with L=1, G=1 and 3 agents, queued agents are not active and have no started_at', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 1, slots: new PQueue({ concurrency: 1 }) });
    await settle();
    // exactly one agent is active: one LLM call in flight
    expect(w.llm.inFlight).toBe(1);
    // only the active agent was marked started; the two queued ones were not
    expect(w.repo.started.map((s) => s.runId)).toEqual(['r1:A']);
    await drain(w, [done]);
    // the active counter never rose above 1
    expect(w.llm.maxInFlight).toBe(1);
    // agents ran in request order
    expect(w.repo.started.map((s) => s.runId)).toEqual(['r1:A', 'r1:B', 'r1:C']);
  });
});

describe('real parallelism (AC-10, NFR-3)', () => {
  it('AC-10 with L=2 the second agent starts before the first agent LLM call resolves', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B'], { perRunLimit: 2, slots: new PQueue({ concurrency: 8 }) });
    await settle();
    // both LLM calls are in flight although nothing was released yet
    expect(w.llm.pending.map((p) => p.model).sort()).toEqual(['r1:A', 'r1:B']);
    await drain(w, [done]);
  });

  it('AC-10 NFR-3 N = min(L, G) = 4: all four executions start before the first call resolves', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B', 'C', 'D'], { perRunLimit: 4, slots: new PQueue({ concurrency: 4 }) });
    await settle();
    // four calls in flight, none resolved yet
    expect(w.llm.pending).toHaveLength(4);
    // no llm-end event exists yet
    expect(w.events.filter((e) => e.startsWith('llm-end:'))).toEqual([]);
    await drain(w, [done]);
  });
});

describe('process limit G (AC-75, AC-76, AC-77)', () => {
  it('AC-75 G=3, two runs of 3 agents with L=2: the total of active agents equals G', async () => {
    const w = world();
    const slots = new PQueue({ concurrency: 3 });
    const r1 = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 2, slots });
    const r2 = launch(w, 'r2', ['A', 'B', 'C'], { perRunLimit: 2, slots });
    await drain(w, [r1.done, r2.done]);
    // never above G in total, and G is actually reached
    expect(w.llm.maxInFlight).toBe(3);
  });

  it('AC-76 NFR-1 two runs on different PRs respect L per run and G in total and both reach a terminal status', async () => {
    const w = world();
    const slots = new PQueue({ concurrency: 3 });
    const r1 = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 2, slots });
    const r2 = launch(w, 'r2', ['A', 'B', 'C'], { perRunLimit: 2, slots });
    await drain(w, [r1.done, r2.done]);
    // each run stays within L
    expect(w.llm.maxByTag.get('r1')!).toBeLessThanOrEqual(2);
    expect(w.llm.maxByTag.get('r2')!).toBeLessThanOrEqual(2);
    // with 3 free process slots and two runs, one run must have used 2 slots
    expect(Math.max(w.llm.maxByTag.get('r1')!, w.llm.maxByTag.get('r2')!)).toBe(2);
    // the sum never exceeded G
    expect(w.llm.maxInFlight).toBeLessThanOrEqual(3);
    // both runs finished all their agents
    expect([...r1.jobs, ...r2.jobs].map((j) => w.repo.status.get(j.runId))).toEqual(Array(6).fill('done'));
  });

  it('AC-77 G=1, two runs: free process slots are granted in the order agents became eligible', async () => {
    const w = world();
    const slots = new PQueue({ concurrency: 1 });
    const r1 = launch(w, 'r1', ['A', 'B'], { perRunLimit: 2, slots });
    await settle(); // run 1's agents are eligible first (A active, B waiting for the process slot)
    const r2 = launch(w, 'r2', ['A', 'B'], { perRunLimit: 2, slots });
    await settle(); // run 2's agents become eligible after run 1's
    await drain(w, [r1.done, r2.done]);
    // starts follow eligibility order
    expect(w.llm.startOrder).toEqual(['r1:A', 'r1:B', 'r2:A', 'r2:B']);
    // and the single process slot was never shared
    expect(w.llm.maxInFlight).toBe(1);
  });
});

describe('queued state (AC-14, AC-113, AC-119)', () => {
  it('AC-14 AC-119 L=1: the queued agent keeps started_at null and gets exactly one queued event', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B'], { perRunLimit: 1, slots: new PQueue({ concurrency: 8 }) });
    await settle();
    // agent B is still queued: no started_at was written for it
    expect(w.repo.started.map((s) => s.runId)).toEqual(['r1:A']);
    // agent B already has its queued event on its own stream
    const queuedWhileWaiting = w.bus.buffer('r1:B').filter((e) => e.msg === QUEUED_MSG);
    expect(queuedWhileWaiting).toHaveLength(1);
    await drain(w, [done]);
    const queuedEvents = w.bus.buffer('r1:B').filter((e) => e.msg === QUEUED_MSG);
    // still exactly one queued event after the run finished
    expect(queuedEvents).toHaveLength(1);
    // it is an info event
    expect(queuedEvents[0]!.kind).toBe('info');
    // agent B was marked started later, once it left the queue
    expect(w.repo.started.map((s) => s.runId)).toEqual(['r1:A', 'r1:B']);
  });

  it('AC-113 L=1: agent B started_at is set after A resolves, before B\'s provider is resolved, at the current time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z'));
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B'], { perRunLimit: 1, slots: new PQueue({ concurrency: 8 }) });
    await drain(w, [done]);
    const at = (e: string) => w.events.indexOf(e);
    // B left the queue only after A's LLM call resolved
    expect(at('started:r1:B')).toBeGreaterThan(at('llm-end:r1:A'));
    // started_at was written before B's provider was resolved
    expect(at('started:r1:B')).toBeGreaterThanOrEqual(0);
    expect(at('started:r1:B')).toBeLessThan(at('resolve:prov-r1:B'));
    // the value is the current time
    expect(w.repo.started.find((s) => s.runId === 'r1:B')!.at.toISOString()).toBe('2026-12-18T10:00:00.000Z');
  });

  it('AC-14 NFR-5 each agent has a queued-time log line and no log field carries prompt, diff or secrets', async () => {
    const w = world();
    const calls: string[] = [];
    const sink = (obj: unknown, msg?: string) => calls.push(JSON.stringify({ obj, msg }));
    const logger = { info: sink, warn: sink, error: sink, debug: sink };
    const { done } = launch(w, 'r1', ['A', 'B'], { perRunLimit: 1, slots: new PQueue({ concurrency: 8 }) }, logger);
    await drain(w, [done]);
    for (const runId of ['r1:A', 'r1:B']) {
      // at least one structured line about this run mentions how long it was queued
      expect(calls.some((c) => c.includes(runId) && /queued/i.test(c))).toBe(true);
    }
    // no system prompt, diff content or key-shaped value is logged
    expect(calls.some((c) => c.includes('You are A.') || c.includes('stripeKey') || /sk-[A-Za-z0-9]{8}/.test(c))).toBe(false);
  });
});

describe('shared pre-work and isolation (AC-11, AC-12, AC-13, AC-118)', () => {
  it('AC-11 the diff and the intent load once for three agents, and every agent gets the same diff', async () => {
    let ensureCalls = 0;
    const intent: PrIntentProvider = {
      ensure: async () => {
        ensureCalls++;
        throw new Error('intent unavailable');
      },
    };
    const w = world({ intent });
    const { done } = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 3, slots: new PQueue({ concurrency: 8 }) });
    await drain(w, [done]);
    // one diff load for the whole run
    expect(w.git.diffCalls).toBe(1);
    // one intent derivation for the whole run
    expect(ensureCalls).toBe(1);
    // the user prompt (which carries the diff) is identical for all three agents
    expect(w.llm.userMessages).toHaveLength(3);
    expect(new Set(w.llm.userMessages).size).toBe(1);
  });

  it('AC-12 a throwing agent fails alone; the others persist review, cost, trace and done status', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 3, slots: new PQueue({ concurrency: 8 }) });
    await drain(w, [done], { 'r1:B': new Error('provider exploded: 429') });
    // only agent B is failed
    expect(['A', 'B', 'C'].map((n) => w.repo.status.get(`r1:${n}`))).toEqual(['done', 'failed', 'done']);
    // B carries its error
    expect(w.repo.errors.get('r1:B')).toContain('provider exploded');
    // A and C persisted a review, B did not
    expect([...w.repo.reviewRuns].sort()).toEqual(['r1:A', 'r1:C']);
    // A and C persisted their cost, B has none
    expect([w.repo.costs.get('r1:A'), w.repo.costs.get('r1:C')].every((c) => c != null)).toBe(true);
    expect(w.repo.costs.get('r1:B') ?? null).toBeNull();
    // every agent persisted a trace
    expect([...w.repo.traces.keys()].sort()).toEqual(['r1:A', 'r1:B', 'r1:C']);
  });

  it('AC-13 AC-118 each agent persists exactly one trace and no trace holds another agent\'s per-agent lines', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['Alpha', 'Bravo'], { perRunLimit: 2, slots: new PQueue({ concurrency: 8 }) });
    await drain(w, [done]);
    // one trace document per run
    expect(w.repo.traces.get('r1:Alpha')).toHaveLength(1);
    expect(w.repo.traces.get('r1:Bravo')).toHaveLength(1);
    const logOf = (id: string) => w.repo.traces.get(id)![0]!.log.map((l) => l.msg);
    // each trace names its own agent
    expect(w.repo.traces.get('r1:Alpha')![0]!.config.agent).toBe('Alpha');
    expect(logOf('r1:Alpha').some((m) => m.includes('Alpha'))).toBe(true);
    // neither trace contains a line of the other agent's stage
    expect(logOf('r1:Alpha').some((m) => m.includes('Bravo'))).toBe(false);
    expect(logOf('r1:Bravo').some((m) => m.includes('Alpha'))).toBe(false);
  });
});

describe('/review jobs stay outside the multi-agent queues (AC-78, AC-114)', () => {
  it('AC-78 AC-114 jobs without linked options run one at a time, never wait on full process slots and never get started_at', async () => {
    const w = world();
    const full = new PQueue({ concurrency: 1 });
    void full.add(() => new Promise<void>(() => undefined)); // a process slot that is never freed
    const jobs = ['A', 'B'].map((n) => ({ agent: agentRow('r1', n), runId: `r1:${n}` }));
    for (const j of jobs) w.repo.status.set(j.runId, 'running');
    const done = w.executor.executeRuns('ws-1', pullFor('r1'), REPO_ROW, jobs);
    await settle();
    // the first agent runs although the multi-agent slots are exhausted
    expect(w.llm.pending.map((p) => p.model)).toEqual(['r1:A']);
    await drain(w, [done]);
    // the second agent only started after the first settled
    expect(w.llm.startOrder).toEqual(['r1:A', 'r1:B']);
    expect(w.llm.maxInFlight).toBe(1);
    // standalone runs never get started_at
    expect(w.repo.started).toEqual([]);
    // and no queued event is published for them
    expect(w.bus.buffer('r1:B').some((e) => e.msg === QUEUED_MSG)).toBe(false);
  });
});

describe('cancellation (AC-80, AC-81, AC-123, AC-124)', () => {
  /** Cancel as POST /runs/:id/cancel does: the stored status AND the bus flag. */
  const cancel = (w: World, runId: string) => {
    w.repo.status.set(runId, 'cancelled');
    w.bus.cancel(runId);
  };

  it('AC-80 AC-123 a queued run cancelled before it gets a slot is skipped and stays cancelled', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B'], { perRunLimit: 1, slots: new PQueue({ concurrency: 8 }) });
    await settle();
    cancel(w, 'r1:B');
    await drain(w, [done]);
    // B never resolved its provider
    expect(w.events).not.toContain('resolve:prov-r1:B');
    // B never called the LLM
    expect(w.llm.startOrder).toEqual(['r1:A']);
    // B's status is still cancelled; A finished normally
    expect(w.repo.status.get('r1:B')).toBe('cancelled');
    expect(w.repo.status.get('r1:A')).toBe('done');
  });

  it('AC-124 a skipped queued run passes its position on: the next queued agent starts right after agent 1', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 1, slots: new PQueue({ concurrency: 8 }) });
    await settle();
    cancel(w, 'r1:B');
    w.llm.release('r1:A');
    await settle();
    // C is now the one in flight; B was skipped
    expect(w.llm.pending.map((p) => p.model)).toEqual(['r1:C']);
    await drain(w, [done]);
    // the LLM saw A then C, with no B call in between
    expect(w.llm.startOrder).toEqual(['r1:A', 'r1:C']);
    // the skipped run never resolved its provider
    expect(w.events).not.toContain('resolve:prov-r1:B');
    expect(w.repo.status.get('r1:C')).toBe('done');
  });

  it('AC-81 cancelling an active agent lets the others finish and the late completion does not overwrite cancelled', async () => {
    const w = world();
    const { done } = launch(w, 'r1', ['A', 'B', 'C'], { perRunLimit: 2, slots: new PQueue({ concurrency: 8 }) });
    await settle();
    // A and B are active, C is queued
    expect(w.llm.pending.map((p) => p.model).sort()).toEqual(['r1:A', 'r1:B']);
    cancel(w, 'r1:A');
    await drain(w, [done]);
    // the cancelled run keeps its status although its LLM call completed afterwards
    expect(w.repo.status.get('r1:A')).toBe('cancelled');
    // the other two agents (one of them was queued behind it) completed
    expect(w.repo.status.get('r1:B')).toBe('done');
    expect(w.repo.status.get('r1:C')).toBe('done');
  });
});
