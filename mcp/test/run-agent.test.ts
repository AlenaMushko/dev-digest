import { describe, expect, it } from 'vitest';
import { ApiContractError, ApiHttpError, ApiUnreachableError } from '../src/api/errors.js';
import { LaunchGuard, launchOrJoin } from '../src/core/launch.js';
import { REQUEST_CAP_MS } from '../src/core/wait.js';
import { runAgentOnPr } from '../src/tools/run-agent.js';
import type { ToolContext } from '../src/tools/types.js';
import { finding, review, type FakeApi } from './support/fake-api.js';
import { call, fakeClock, makeCtx, sc, seededApi } from './support/ctx.js';

const ARGS = { repo: 'acme/payments-api', pr: 482, agent: 'a1' };
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Finish every running run of `agentId` with a review on the Nth listRuns call. */
function finishOn(api: FakeApi, n: number, opts: { agentId?: string; status?: 'done' | 'failed' | 'cancelled'; findings?: string[] } = {}) {
  const agentId = opts.agentId ?? 'a1';
  api.onCall = (method, count) => {
    if (method !== 'listRuns' || count !== n) return;
    for (const r of [...(api.data.runs.p1 ?? [])].filter((x) => x.status === 'running' && x.agent_id === agentId)) {
      const status = opts.status ?? 'done';
      api.finishRun('p1', r.run_id, {
        status,
        ...(status === 'failed' ? { error: 'model error' } : {}),
        ...(status === 'done'
          ? { review: review({ id: `rv-${r.run_id}`, run_id: r.run_id, agent_id: agentId, findings: (opts.findings ?? ['f1']).map((id) => finding({ id })) }) }
          : {}),
      });
    }
  };
}

describe('run_agent_on_pr: happy paths', () => {
  it('creates a run, polls 2 s then 5 s, returns findings of exactly that run', async () => {
    const api = seededApi();
    api.data.reviews.p1 = [review({ id: 'old', run_id: 'run-old', agent_id: 'a1', created_at: '2030-01-01T00:00:00.000Z', findings: [finding({ id: 'foreign' })] })];
    finishOn(api, 8);
    const ctx = makeCtx(api);
    const r = await call(runAgentOnPr, ARGS, ctx);
    expect(sc(r)).toMatchObject({ status: 'done', origin: 'created', run_id: 'run-1', agent: { id: 'a1' }, duration_ms: 1000, cost_usd: 0.01 });
    expect(sc(r).findings.map((f: { id: string }) => f.id)).toEqual(['f1']); // never the newer foreign review
    expect(api.count('startReview')).toBe(1);
    expect(ctx.clock.sleeps.slice(0, 6)).toEqual([2000, 2000, 2000, 2000, 2000, 5000]);
  });
  it('reports progress while waiting', async () => {
    const api = seededApi();
    finishOn(api, 4);
    const seen: number[] = [];
    await call(runAgentOnPr, ARGS, makeCtx(api, { progress: (_m, waited) => seen.push(waited) }));
    expect(seen.length).toBeGreaterThan(0);
  });
  it('joins the active run of the same agent without starting one', async () => {
    const api = seededApi();
    api.recordRun('p1', 'a1');
    finishOn(api, 3);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r)).toMatchObject({ status: 'done', origin: 'joined', run_id: 'run-1' });
    expect(api.count('startReview')).toBe(0);
  });
  it('an active run of ANOTHER agent is not joined', async () => {
    const api = seededApi();
    api.recordRun('p1', 'a2');
    finishOn(api, 6);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).origin).toBe('created');
    expect(api.count('startReview')).toBe(1);
  });
  it('refuses a disabled agent before any paid call', async () => {
    const api = seededApi();
    const r = await call(runAgentOnPr, { ...ARGS, agent: 'Legacy' }, makeCtx(api));
    expect(sc(r).error.code).toBe('agent_disabled');
    expect(api.count('startReview')).toBe(0);
  });
  it('unknown agent → agent_not_found with list_agents as next', async () => {
    const r = await call(runAgentOnPr, { ...ARGS, agent: 'zzz' }, makeCtx(seededApi()));
    expect(sc(r).error).toMatchObject({ code: 'agent_not_found', next: 'call list_agents for valid ids' });
  });
});

describe('run_agent_on_pr: run outcomes', () => {
  it('failed run → isError, asks before re-running', async () => {
    const api = seededApi();
    finishOn(api, 4, { status: 'failed' });
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r)).toMatchObject({ status: 'failed', error_message: 'model error' });
    expect(sc(r).next).toContain('ask the user before re-running');
  });
  it('cancelled run → isError status cancelled', async () => {
    const api = seededApi();
    finishOn(api, 4, { status: 'cancelled' });
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).status).toBe('cancelled');
  });
  it('done run whose review is missing → review_not_found_for_run, never another review', async () => {
    const api = seededApi();
    api.data.reviews.p1 = [review({ id: 'other', run_id: 'someone-else', agent_id: 'a1' })];
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 4) api.finishRun('p1', 'run-1', { status: 'done' }); // no review attached
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).error).toMatchObject({ code: 'review_not_found_for_run', retryable: true });
  });
});

describe('run_agent_on_pr: deadline', () => {
  it('still_running at the deadline; run is NOT cancelled; one final check after it', async () => {
    const api = seededApi();
    const ctx = makeCtx(api);
    const times: number[] = [];
    api.onCall = (m) => {
      if (m === 'listRuns') times.push(ctx.clock.now());
    };
    const t0 = ctx.clock.now();
    const r = await call(runAgentOnPr, { ...ARGS, max_wait_seconds: 10 }, ctx);
    expect(sc(r)).toMatchObject({ status: 'still_running', origin: 'created', run_id: 'run-1', waited_seconds: 10 });
    expect(r.isError).toBeUndefined();
    expect(sc(r).next).toContain('get_findings');
    expect(api.count('cancelRun')).toBe(0);
    expect(ctx.clock.now() - t0).toBeLessThanOrEqual(10_000 + REQUEST_CAP_MS);
    expect(times.at(-1)).toBe(t0 + 10_000); // the single final check sits exactly on the deadline
  });
  it('clamps max_wait_seconds to the configured cap', async () => {
    const ctx = makeCtx(seededApi());
    const r = await call(runAgentOnPr, { ...ARGS, max_wait_seconds: 900 }, { ...ctx, config: { ...ctx.config, wait: { ...ctx.config.wait, maxSeconds: 20 } } } as ToolContext);
    expect(sc(r).waited_seconds).toBe(20);
  });
  it('429 on a poll sleeps min(Retry-After, remaining)', async () => {
    const api = seededApi();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 2) {
        api.failOn.listRuns = new ApiHttpError(429, null, 'slow down', 600_000);
        api.failTimes.listRuns = 1;
      }
    };
    const ctx = makeCtx(api);
    // hook fires AFTER call 2 is logged but BEFORE its value, so call 2 (first poll) fails with 429
    await call(runAgentOnPr, { ...ARGS, max_wait_seconds: 10 }, ctx);
    expect(ctx.clock.sleeps[0]).toBe(10_000); // clamped from 600 000
    expect(Math.max(...ctx.clock.sleeps)).toBeLessThanOrEqual(10_000);
  });
  it('up to 3 transient unreachable errors are retried; the 4th is an error', async () => {
    const mk = (times: number) => {
      const api = seededApi();
      finishOn(api, 4 + times);
      api.onCall = ((prev) => (m: string, n: number) => {
        if (m === 'listRuns' && n === 2) {
          api.failOn.listRuns = new ApiUnreachableError('down', false);
          api.failTimes.listRuns = times;
        }
        prev?.(m, n);
      })(api.onCall);
      return api;
    };
    expect(sc(await call(runAgentOnPr, ARGS, makeCtx(mk(3)))).status).toBe('done');
    const r = await call(runAgentOnPr, ARGS, makeCtx(mk(4)));
    expect(sc(r).error).toMatchObject({ code: 'api_unreachable' });
  });
});

describe('run_agent_on_pr: concurrency (in-process single flight)', () => {
  it('2 parallel calls, same PR + agent → exactly 1 startReview; one created, one joined', async () => {
    const api = seededApi();
    const gate = api.deferStart();
    finishOn(api, 6);
    const guard = new LaunchGuard(); // one server process = one guard shared by all calls
    const a = call(runAgentOnPr, ARGS, makeCtx(api, { launches: guard }));
    const b = call(runAgentOnPr, ARGS, makeCtx(api, { launches: guard }));
    await tick();
    expect(api.count('startReview')).toBe(1);
    gate.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(api.count('startReview')).toBe(1);
    expect([sc(ra).origin, sc(rb).origin].sort()).toEqual(['created', 'joined']);
    expect(sc(ra).run_id).toBe(sc(rb).run_id);
  });
  it('different agents in parallel → 2 starts', async () => {
    const api = seededApi();
    const gate = api.deferStart();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n >= 6) for (const r of [...(api.data.runs.p1 ?? [])].filter((x) => x.status === 'running'))
        api.finishRun('p1', r.run_id, { status: 'done', review: review({ id: `rv-${r.run_id}`, run_id: r.run_id, agent_id: r.agent_id, findings: [finding({ id: `f-${r.run_id}` })] }) });
    };
    const guard = new LaunchGuard();
    const a = call(runAgentOnPr, ARGS, makeCtx(api, { launches: guard }));
    const b = call(runAgentOnPr, { ...ARGS, agent: 'a2' }, makeCtx(api, { launches: guard }));
    await tick();
    expect(api.count('startReview')).toBe(2);
    gate.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(new Set([sc(ra).run_id, sc(rb).run_id]).size).toBe(2);
    expect([sc(ra).origin, sc(rb).origin]).toEqual(['created', 'created']);
  });
});

describe('run_agent_on_pr: client abort', () => {
  it('abort while waiting on a CREATED run → exactly one cancelRun for that run', async () => {
    const api = seededApi();
    const ac = new AbortController();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 3) ac.abort();
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal }));
    expect(sc(r).error.code).toBe('cancelled_by_client');
    expect(api.calls.filter((c) => c.method === 'cancelRun').map((c) => c.args[0])).toEqual(['run-1']);
    expect(sc(r).error.next).toContain('ask the user before re-running');
  });
  it('abort while waiting on a JOINED run → no cancel', async () => {
    const api = seededApi();
    api.recordRun('p1', 'a1');
    const ac = new AbortController();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 2) ac.abort();
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal }));
    expect(sc(r).error.code).toBe('cancelled_by_client');
    expect(api.count('cancelRun')).toBe(0);
    expect(sc(r).error.message).toContain('keeps running');
  });
  it('abort DURING startReview → waits for the response, then cancels the run it created', async () => {
    const api = seededApi();
    const gate = api.deferStart();
    const ac = new AbortController();
    const p = call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal }));
    await tick();
    ac.abort();
    await tick();
    expect(api.count('cancelRun')).toBe(0); // response not back yet
    gate.release();
    const r = await p;
    expect(sc(r).error.code).toBe('cancelled_by_client');
    expect(api.calls.filter((c) => c.method === 'cancelRun').map((c) => c.args[0])).toEqual(['run-1']);
    expect(api.count('startReview')).toBe(1);
  });
  it('abort when the result is already available → result returned, no cancel', async () => {
    const api = seededApi();
    const ac = new AbortController();
    finishOn(api, 3);
    const prev = api.onCall!;
    api.onCall = (m, n) => {
      prev(m, n);
      if (m === 'listReviews') ac.abort();
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal }));
    expect(sc(r).status).toBe('done');
    expect(api.count('cancelRun')).toBe(0);
  });
  it('creator aborts while another caller waits on the same run → no cancel', async () => {
    const api = seededApi();
    const gate = api.deferStart();
    const ac = new AbortController();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 4) ac.abort();
      if (m === 'listRuns' && n === 9) api.finishRun('p1', 'run-1', { status: 'done', review: review({ id: 'rv', run_id: 'run-1', agent_id: 'a1', findings: [finding({ id: 'f1' })] }) });
    };
    const guard = new LaunchGuard();
    const a = call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal, launches: guard }));
    const b = call(runAgentOnPr, ARGS, makeCtx(api, { launches: guard }));
    await tick();
    gate.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(sc(ra).error.code).toBe('cancelled_by_client');
    expect(sc(rb).status).toBe('done');
    expect(api.count('cancelRun')).toBe(0);
  });
});

describe('run_agent_on_pr: startReview failures are never retryable', () => {
  const failures: [string, unknown][] = [
    ['timeout', new ApiUnreachableError('no response', true)],
    ['connection refused', new ApiUnreachableError('refused', false)],
    ['500', new ApiHttpError(500, null, 'boom', null)],
    ['502', new ApiHttpError(502, null, 'bad gateway', null)],
    ['unreadable 2xx', new ApiContractError('POST', '/x', 'bad body')],
    ['400', new ApiHttpError(400, 'bad', 'bad request', null)],
    ['404', new ApiHttpError(404, 'nf', 'gone', null)],
    ['409', new ApiHttpError(409, 'conflict', 'busy', null)],
    ['422', new ApiHttpError(422, 'invalid', 'nope', null)],
    ['429', new ApiHttpError(429, null, 'slow', 30_000)],
    ['429 without Retry-After', new ApiHttpError(429, null, 'slow', null)],
    ['plain Error', new Error('weird')],
  ];
  it.each(failures)('%s → isError, retryable:false, single POST, never an unconditional re-run', async (_n, err) => {
    const api = seededApi();
    api.failOn.startReview = err;
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).error.retryable).toBe(false);
    expect(api.count('startReview')).toBe(1);
    expect(sc(r).error.next).not.toMatch(/call run_agent_on_pr/i);
    expect(sc(r).error.next).toMatch(/ask the user|get_findings|fix|wait/i);
  });
  it('ambiguous + no new run observed → start_unconfirmed (two rechecks only)', async () => {
    const api = seededApi();
    api.failOn.startReview = new ApiUnreachableError('lost', true);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).error).toMatchObject({ code: 'start_unconfirmed', retryable: false });
    expect(sc(r).error.next).toContain('get_findings(repo, pr, agent)');
    expect(api.count('listRuns')).toBe(1 + 2);
  });
  it('recovery stays inside the call deadline: expired → one check, no sleep; short budget → sleep clamped', async () => {
    const expired = seededApi();
    expired.failOn.startReview = new ApiUnreachableError('lost', true);
    const c1 = fakeClock();
    await expect(
      launchOrJoin({ api: expired, clock: c1, guard: new LaunchGuard(), pull: { id: 'p1' }, agent: { id: 'a1' }, deadlineAt: c1.now() }),
    ).rejects.toMatchObject({ code: 'start_unconfirmed' });
    expect(expired.count('listRuns')).toBe(1 + 1); // snapshot + the one check that always runs
    expect(c1.sleeps).toEqual([]);

    const short = seededApi();
    short.failOn.startReview = new ApiUnreachableError('lost', true);
    const c2 = fakeClock();
    await expect(
      launchOrJoin({ api: short, clock: c2, guard: new LaunchGuard(), pull: { id: 'p1' }, agent: { id: 'a1' }, deadlineAt: c2.now() + 500 }),
    ).rejects.toBeDefined();
    expect(c2.sleeps).toEqual([500]); // clamped from 2000 to the time left
  });
  it('a pre-existing FINISHED run of the same agent is never confirmation', async () => {
    const api = seededApi();
    api.data.runs.p1 = [{ run_id: 'old', agent_id: 'a1', agent_name: 'Security', status: 'done', error: null, duration_ms: 1, cost_usd: 0, ran_at: null }];
    api.data.reviews.p1 = [review({ id: 'rv-old', run_id: 'old', agent_id: 'a1' })];
    api.failOn.startReview = new ApiUnreachableError('lost', true);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).error.code).toBe('start_unconfirmed');
  });
  it('lost response but a NEW run of this agent exists → recovered, treated as joined', async () => {
    const api = seededApi();
    api.loseStartResponse = new ApiUnreachableError('lost', true);
    finishOn(api, 6);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r)).toMatchObject({ status: 'done', origin: 'joined', recovered: true, run_id: 'run-1' });
    expect(api.count('startReview')).toBe(1);
  });
  it('a recovered run is not cancelled on abort (cannot be proven ours)', async () => {
    const api = seededApi();
    api.loseStartResponse = new ApiUnreachableError('lost', true);
    const ac = new AbortController();
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 4) ac.abort();
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api, { signal: ac.signal }));
    expect(sc(r).error.code).toBe('cancelled_by_client');
    expect(api.count('cancelRun')).toBe(0);
  });
  it('a new run of a DIFFERENT agent is ignored', async () => {
    const api = seededApi();
    api.failOn.startReview = new ApiHttpError(503, null, 'down', null);
    api.onCall = (m, n) => {
      if (m === 'listRuns' && n === 2) api.recordRun('p1', 'a2');
    };
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).error.code).toBe('start_unconfirmed');
  });
  it('snapshot unreadable + ambiguous POST → start_unconfirmed straight away, no guessing', async () => {
    const api = seededApi();
    api.recordRun('p1', 'a2'); // so a guess would have something to latch onto
    api.failOn.listRuns = new Error('snapshot failed');
    api.failTimes.listRuns = 1;
    api.failOn.startReview = new ApiUnreachableError('lost', true);
    const r = await call(runAgentOnPr, ARGS, makeCtx(api));
    expect(sc(r).error.code).toBe('start_unconfirmed');
    expect(api.count('listRuns')).toBe(1);
  });
  it('no error `next` anywhere tells the caller to re-run on its own', async () => {
    const outs = [
      await call(runAgentOnPr, { ...ARGS, agent: 'Legacy' }, makeCtx(seededApi())),
      await call(runAgentOnPr, ARGS, makeCtx(Object.assign(seededApi(), { failWith: new ApiUnreachableError('x', false) }))),
    ];
    for (const r of outs) expect(JSON.stringify(sc(r).error)).not.toMatch(/call run_agent_on_pr again|run_agent_on_pr again/i);
  });
});
