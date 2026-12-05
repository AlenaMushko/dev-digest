import { describe, expect, it } from 'vitest';
import { getBlastRadius } from '../src/tools/blast-radius.js';
import { getConventions } from '../src/tools/conventions.js';
import { listAgents } from '../src/tools/list-agents.js';
import type { Convention } from '../src/api/types.js';
import { agent, FakeApi, repo } from './support/fake-api.js';
import { call, makeCtx, sc, seededApi } from './support/ctx.js';
import { loadConfig } from '../src/config.js';

describe('list_agents', () => {
  it('hides disabled agents by default and shows them on request', async () => {
    const api = seededApi();
    const def = await call(listAgents, {}, makeCtx(api));
    expect(sc(def).agents.map((a: { id: string }) => a.id)).toEqual(['a1', 'a2']);
    const all = await call(listAgents, { include_disabled: true }, makeCtx(api));
    expect(sc(all).total).toBe(3);
    expect(all.content[0]!.text).toContain('(disabled)');
  });
  it('an empty list is a success with a next step', async () => {
    const r = await call(listAgents, {}, makeCtx(new FakeApi()));
    expect(r.isError).toBeUndefined();
    expect(sc(r)).toMatchObject({ status: 'ok', agents: [], total: 0 });
    expect(sc(r).next).toContain('create an agent');
  });
  it('caps a long description and maps API failures to an error with next', async () => {
    const api = new FakeApi({ agents: [agent({ id: 'a1', name: 'X', description: 'd'.repeat(500) })] });
    expect(sc(await call(listAgents, {}, makeCtx(api))).agents[0].description.length).toBeLessThanOrEqual(200);
    api.failWith = new Error('boom');
    const r = await call(listAgents, {}, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).error.next).toBeTruthy();
  });
  it('is a pure read', async () => {
    const api = seededApi();
    await call(listAgents, {}, makeCtx(api));
    expect(api.calls.map((c) => c.method)).toEqual(['listAgents']);
  });
});

describe('get_blast_radius stub', () => {
  it('always says not implemented and makes no API call', async () => {
    const api = seededApi();
    const r = await call(getBlastRadius, { repo: 'acme/payments-api', pr: 1 }, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).error).toMatchObject({ code: 'not_implemented', retryable: false });
    expect(sc(r).error.next).toContain('get_findings');
    expect(api.calls).toEqual([]);
  });
});

const conv = (o: Partial<Convention> & { id: string }): Convention => ({
  rule: `rule ${o.id}`,
  confidence: 0.5,
  accepted: false,
  ...o,
});
const SCAN = { at: '2026-01-01T00:00:00Z', commit_sha: 'abc' };
function convApi(candidates: Convention[], scan: typeof SCAN | null = SCAN) {
  return new FakeApi({ repos: [repo('r1', 'acme/payments-api')], conventions: { r1: { scan, candidates } } });
}
const ARGS = { repo: 'acme/payments-api' };

describe('get_conventions', () => {
  const rows = [
    conv({ id: 'c1', accepted: true, status: 'accepted', confidence: 0.9, category: 'naming' }),
    conv({ id: 'c2', status: 'pending', confidence: 0.7 }),
    conv({ id: 'c3', status: 'rejected', confidence: 0.99 }),
    conv({ id: 'c4', accepted: true, confidence: 0.6 }), // legacy row without status
  ];
  it('defaults to accepted, ordered by confidence', async () => {
    const r = await call(getConventions, ARGS, makeCtx(convApi(rows)));
    expect(sc(r).conventions.map((c: { id: string }) => c.id)).toEqual(['c1', 'c4']);
    expect(sc(r).filter).toBe('accepted');
  });
  it('pending and all filters', async () => {
    const api = convApi(rows);
    expect(sc(await call(getConventions, { ...ARGS, status: 'pending' }, makeCtx(api))).conventions).toHaveLength(1);
    expect(sc(await call(getConventions, { ...ARGS, status: 'all' }, makeCtx(api))).pagination.total).toBe(4);
  });
  it('never scanned → not_scanned error, never any write/scan call', async () => {
    const api = convApi([], null);
    const r = await call(getConventions, ARGS, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).error.code).toBe('not_scanned');
    expect(sc(r).error.next).toContain('never scans');
    expect(api.calls.map((c) => c.method).sort()).toEqual(['listConventions', 'listRepos']);
  });
  it('evidence has a stable type; full adds snippet and bad_example', async () => {
    const withEv = conv({
      id: 'c1',
      accepted: true,
      bad_example: 'bad()',
      evidence: [{ path: 'a.ts', line_start: 3, line_end: 5, snippet: 's'.repeat(900) }],
    });
    const legacy = conv({ id: 'c2', accepted: true, confidence: 0.1, evidence_path: 'b.ts', evidence_snippet: 'x' });
    const api = convApi([withEv, legacy]);
    const concise = sc(await call(getConventions, ARGS, makeCtx(api))).conventions;
    expect(concise[0].evidence).toEqual([{ path: 'a.ts', line_start: 3, line_end: 5 }]);
    expect(concise[1].evidence).toEqual([{ path: 'b.ts', line_start: null, line_end: null }]);
    expect('bad_example' in concise[0]).toBe(false);
    const full = await call(getConventions, { ...ARGS, detail: 'full' }, makeCtx(api));
    const f = sc(full).conventions[0];
    expect(f.bad_example).toBe('bad()');
    expect(f.evidence[0].snippet.length).toBeLessThanOrEqual(300);
    expect(sc(full).truncation).toMatchObject({ truncated: true, reason: 'field_cap' });
  });
  it('paging with a tiny budget and oversize rules terminates and returns every id once', async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      conv({ id: `c${String(i).padStart(2, '0')}`, accepted: true, confidence: 1 - i / 100, rule: 'r'.repeat(i % 3 === 0 ? 5000 : 40) }),
    );
    const api = convApi(many);
    const config = { ...loadConfig({}), outputBudgetChars: { concise: 500, full: 500 } };
    const seen: string[] = [];
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const r = await call(getConventions, { ...ARGS, offset, limit: 100 }, makeCtx(api, { config }));
      const out = sc(r);
      expect(out.pagination.returned).toBeGreaterThanOrEqual(1);
      seen.push(...out.conventions.map((c: { id: string }) => c.id));
      const next: number | null = out.pagination.next_offset;
      if (next !== null) expect(next).toBeGreaterThan(offset);
      offset = next;
      expect(++pages).toBeLessThanOrEqual(many.length);
    }
    expect([...seen].sort()).toEqual(many.map((c) => c.id).sort());
  });
  it('accepts repo_id instead of repo', async () => {
    const r = await call(getConventions, { repo_id: 'r1' }, makeCtx(convApi([])));
    expect(sc(r).repo).toBe('acme/payments-api');
  });
  it('neither repo nor repo_id → invalid_argument', async () => {
    const r = await call(getConventions, {}, makeCtx(convApi([])));
    expect(sc(r).error).toMatchObject({ code: 'invalid_argument' });
  });
  it('unknown repo → repo_not_found with next', async () => {
    const r = await call(getConventions, { repo: 'x/y' }, makeCtx(convApi([])));
    expect(sc(r).error).toMatchObject({ code: 'repo_not_found' });
  });
});
