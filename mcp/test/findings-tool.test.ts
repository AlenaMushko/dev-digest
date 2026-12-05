import { describe, expect, it } from 'vitest';
import { getFindings } from '../src/tools/findings.js';
import type { Run } from '../src/api/types.js';
import { finding, review } from './support/fake-api.js';
import { call, makeCtx, sc, seededApi } from './support/ctx.js';

const BASE = { repo: 'acme/payments-api', pr: 482 };
const run = (o: Partial<Run> & { run_id: string }): Run => ({
  agent_id: 'a1',
  agent_name: 'Security',
  status: 'running',
  error: null,
  duration_ms: null,
  cost_usd: null,
  ran_at: '2026-01-01T00:00:00.000Z',
  ...o,
});

function api() {
  const a = seededApi();
  a.data.reviews.p1 = [
    review({ id: 'rv1', run_id: 'runX', agent_id: 'a1', created_at: '2026-01-01T00:00:00.000Z', findings: [finding({ id: 'fX1', severity: 'CRITICAL' }), finding({ id: 'fX2', severity: 'SUGGESTION' })] }),
    review({ id: 'rv2', run_id: 'runY', agent_id: 'a2', agent_name: 'Perf', created_at: '2026-02-01T00:00:00.000Z', findings: [finding({ id: 'fY1' })] }),
    review({ id: 'rv3', run_id: 'runS', agent_id: 'a1', kind: 'summary', created_at: '2026-03-01T00:00:00.000Z', findings: [finding({ id: 'fS' })] }),
  ];
  return a;
}
const ids = (r: { structuredContent?: Record<string, any> }) => r.structuredContent!.findings.map((f: { id: string }) => f.id);

describe('get_findings: finished reviews', () => {
  it('without run_id: latest kind=review across agents, names agent + run_id, summaries ignored', async () => {
    const r = await call(getFindings, BASE, makeCtx(api()));
    expect(sc(r)).toMatchObject({ status: 'done', run_id: 'runY', agent: { id: 'a2', name: 'Perf' } });
    expect(ids(r)).toEqual(['fY1']);
  });
  it('blank run_id / agent (what form clients send for untouched fields) mean "not set"', async () => {
    for (const blank of ['', '   ']) {
      const r = await call(getFindings, { ...BASE, run_id: blank, agent: blank }, makeCtx(api()));
      expect(sc(r).status, JSON.stringify(sc(r))).toBe('done');
      expect(sc(r).run_id).toBe('runY');
    }
    const narrowed = await call(getFindings, { ...BASE, run_id: '', agent: 'security' }, makeCtx(api()));
    expect(sc(narrowed).run_id).toBe('runX');
    const unknown = await call(getFindings, { ...BASE, run_id: ' ' }, makeCtx(api()));
    expect(sc(unknown).status).toBe('done');
  });
  it('agent narrows "latest" (by name)', async () => {
    const r = await call(getFindings, { ...BASE, agent: 'security' }, makeCtx(api()));
    expect(sc(r).run_id).toBe('runX');
  });
  it('run_id is an exact match: a newer foreign review never leaks', async () => {
    const r = await call(getFindings, { ...BASE, run_id: 'runX' }, makeCtx(api()));
    expect(sc(r).run_id).toBe('runX');
    expect(ids(r)).toEqual(['fX1', 'fX2']);
  });
  it('run_id of another agent than `agent` → run_agent_mismatch', async () => {
    const r = await call(getFindings, { ...BASE, run_id: 'runY', agent: 'a1' }, makeCtx(api()));
    expect(r.isError).toBe(true);
    expect(sc(r).error.code).toBe('run_agent_mismatch');
  });
  it('filters, details and pages', async () => {
    const a = api();
    expect(ids(await call(getFindings, { ...BASE, run_id: 'runX', min_severity: 'CRITICAL' }, makeCtx(a)))).toEqual(['fX1']);
    const full = await call(getFindings, { ...BASE, run_id: 'runX', detail: 'full' }, makeCtx(a));
    expect(sc(full).findings[0].rationale).toBe('because');
    const concise = await call(getFindings, { ...BASE, run_id: 'runX' }, makeCtx(a));
    expect('rationale' in sc(concise).findings[0]).toBe(false);
    const p2 = await call(getFindings, { ...BASE, run_id: 'runX', limit: 1, offset: 1 }, makeCtx(a));
    expect(ids(p2)).toEqual(['fX2']);
    expect(sc(p2).pagination).toMatchObject({ total: 2, has_more: false, next_offset: null });
  });
  it('reports a newer active run as active_run_id', async () => {
    const a = api();
    a.data.active.p1 = [{ run_id: 'runNew', agent_id: 'a2', agent_name: 'Perf', ran_at: '2026-06-01T00:00:00.000Z' }];
    expect(sc(await call(getFindings, BASE, makeCtx(a))).active_run_id).toBe('runNew');
    expect(sc(await call(getFindings, { ...BASE, agent: 'a1' }, makeCtx(a))).active_run_id).toBeUndefined();
  });
  it('only reads: no POST-like call is ever made', async () => {
    const a = api();
    await call(getFindings, BASE, makeCtx(a));
    await call(getFindings, { ...BASE, run_id: 'nope' }, makeCtx(a));
    const methods = new Set(a.calls.map((c) => c.method));
    expect(methods.has('startReview')).toBe(false);
    expect(methods.has('cancelRun')).toBe(false);
  });
});

describe('get_findings: run without a review yet', () => {
  const withRun = (r: Run) => {
    const a = api();
    a.data.runs.p1 = [r];
    return a;
  };
  it('running → still_running (OK, not an error)', async () => {
    const r = await call(getFindings, { ...BASE, run_id: 'runR' }, makeCtx(withRun(run({ run_id: 'runR' }))));
    expect(r.isError).toBeUndefined();
    expect(sc(r)).toMatchObject({ status: 'still_running', run_id: 'runR', poll_after_seconds: 30 });
  });
  it('failed / cancelled are read as information, not isError', async () => {
    const f = await call(getFindings, { ...BASE, run_id: 'runR' }, makeCtx(withRun(run({ run_id: 'runR', status: 'failed', error: 'LLM down' }))));
    expect(f.isError).toBeUndefined();
    expect(sc(f)).toMatchObject({ status: 'failed', error_message: 'LLM down' });
    expect(sc(f).next).toContain('ask the user before re-running');
    const c = await call(getFindings, { ...BASE, run_id: 'runR' }, makeCtx(withRun(run({ run_id: 'runR', status: 'cancelled' }))));
    expect(sc(c)).toMatchObject({ status: 'cancelled', error_message: null });
  });
  it('done but no matching review → review_not_found_for_run (retryable), never the latest review', async () => {
    const r = await call(getFindings, { ...BASE, run_id: 'runR' }, makeCtx(withRun(run({ run_id: 'runR', status: 'done' }))));
    expect(r.isError).toBe(true);
    expect(sc(r).error).toMatchObject({ code: 'review_not_found_for_run', retryable: true });
  });
  it('unknown run → run_not_found', async () => {
    const r = await call(getFindings, { ...BASE, run_id: 'ghost' }, makeCtx(api()));
    expect(sc(r).error.code).toBe('run_not_found');
  });
  it('agent differs from the run owner → run_agent_mismatch; matching agent → still_running', async () => {
    const a = withRun(run({ run_id: 'runR', agent_id: 'a2', agent_name: 'Perf' }));
    const bad = await call(getFindings, { ...BASE, run_id: 'runR', agent: 'a1' }, makeCtx(a));
    expect(sc(bad).error.code).toBe('run_agent_mismatch');
    const good = await call(getFindings, { ...BASE, run_id: 'runR', agent: 'Perf' }, makeCtx(a));
    expect(sc(good).status).toBe('still_running');
  });
});

describe('get_findings: no run_id and no review', () => {
  it('an active run → still_running for it; nothing → no_review that asks before running', async () => {
    const a = seededApi();
    a.data.active.p1 = [{ run_id: 'runA', agent_id: 'a1', agent_name: 'Security', ran_at: null }];
    expect(sc(await call(getFindings, BASE, makeCtx(a)))).toMatchObject({ status: 'still_running', run_id: 'runA' });
    const none = await call(getFindings, BASE, makeCtx(seededApi()));
    expect(none.isError).toBe(true);
    expect(sc(none).error.code).toBe('no_review');
    expect(sc(none).error.next).toContain('ask the user');
  });
  it('unknown repo / PR / agent lead onward', async () => {
    const a = api();
    expect(sc(await call(getFindings, { ...BASE, repo: 'x/y' }, makeCtx(a))).error.code).toBe('repo_not_found');
    expect(sc(await call(getFindings, { ...BASE, pr: 9 }, makeCtx(a))).error.code).toBe('pr_not_found');
    const ag = await call(getFindings, { ...BASE, agent: 'nobody' }, makeCtx(a));
    expect(sc(ag).error).toMatchObject({ code: 'agent_not_found', next: 'call list_agents for valid ids' });
  });
});
