import { describe, expect, it } from 'vitest';
import { ApiHttpError } from '../src/api/errors.js';
import type { BlastRadius } from '../src/api/types.js';
import { getBlastRadius } from '../src/tools/blast-radius.js';
import { loadConfig } from '../src/config.js';
import { call, makeCtx, sc, seededApi } from './support/ctx.js';

const blast = (over: Partial<BlastRadius> = {}): BlastRadius => ({
  changed_symbols: [
    { name: 'rateLimit', file: 'src/middleware/ratelimit.ts', kind: 'function' },
    { name: 'bucketKey', file: 'src/middleware/ratelimit.ts', kind: 'function' },
  ],
  downstream: [
    {
      symbol: 'rateLimit',
      callers: [
        { name: 'publicRouter', file: 'src/api/public/index.ts', line: 23 },
        { name: 'app', file: 'src/server.ts', line: 88 },
      ],
      callers_total: 2,
      endpoints_affected: ['GET /api/public/items'],
      crons_affected: ['reset-rate-buckets (hourly)'],
    },
    { symbol: 'bucketKey', callers: [{ name: 'resetBuckets', file: 'src/jobs/reset-buckets.ts', line: 8 }], callers_total: 1, endpoints_affected: [], crons_affected: [] },
  ],
  summary: '2 impacted symbol(s) of 2 in changed files: 3 caller(s), 1 endpoint(s), 1 cron job(s).',
  head_sha: 'a1b2c3d4e5f6',
  index_sha: 'f00dfeed1234',
  indexed_at: '2026-12-01T10:00:00Z',
  degraded: false,
  reason: null,
  stats: { symbols: 2, callers: 3, endpoints: 1, crons: 1 },
  truncated: false,
  ...over,
});
const apiWith = (b: BlastRadius) => {
  const api = seededApi();
  api.data.blast['r1#482'] = b;
  return api;
};
const args = { repo: 'acme/payments-api', pr: 482 };

describe('get_blast_radius', () => {
  it('returns the server numbers and provenance; read-only: GET repos + blast only, never listPulls', async () => {
    const api = apiWith(blast());
    const r = await call(getBlastRadius, args, makeCtx(api));
    expect(r.isError).toBeUndefined();
    expect(sc(r)).toMatchObject({
      status: 'ok',
      repo: 'acme/payments-api',
      pr: 482,
      head_sha: 'a1b2c3d4e5f6',
      index_sha: 'f00dfeed1234',
      degraded: false,
      reason: null,
      index_cap_hit: false,
      stats: { symbols: 2, callers: 3, endpoints: 1, crons: 1 },
    });
    expect(sc(r).symbols.map((s: { name: string }) => s.name)).toEqual(['rateLimit', 'bucketKey']);
    expect(sc(r).symbols[0]).toMatchObject({ callers_total: 2, endpoints: ['GET /api/public/items'] });
    expect(sc(r).changed_symbols).toBeUndefined(); // concise
    expect(api.calls.map((c) => c.method)).toEqual(['listRepos', 'getBlastRadius']);
    expect(api.calls.some((c) => c.method === 'listPulls')).toBe(false);
  });

  it('accepts repo_id; detail=full adds changed_symbols', async () => {
    const api = apiWith(blast());
    const r = await call(getBlastRadius, { repo_id: 'r1', pr: 482, detail: 'full' }, makeCtx(api));
    expect(sc(r).changed_symbols).toHaveLength(2);
  });

  it('symbol filter keeps one symbol; unknown symbol explains itself', async () => {
    const api = apiWith(blast());
    const one = await call(getBlastRadius, { ...args, symbol: 'bucketKey' }, makeCtx(api));
    expect(sc(one).symbols.map((s: { name: string }) => s.name)).toEqual(['bucketKey']);
    const none = await call(getBlastRadius, { ...args, symbol: 'nope' }, makeCtx(api));
    expect(sc(none).symbols).toEqual([]);
    expect(none.content[0]!.text).toContain('No callers recorded for symbol "nope"');
  });

  it('complete index + no callers says so; it is not degraded', async () => {
    const r = await call(getBlastRadius, args, makeCtx(apiWith(blast({ downstream: [], stats: { symbols: 0, callers: 0, endpoints: 0, crons: 0 } }))));
    expect(sc(r)).toMatchObject({ degraded: false, symbols: [] });
    expect(r.content[0]!.text).toContain('Complete index: no downstream callers');
  });

  it.each(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data'] as const)(
    'degraded %s is ok + warning + actionable next, never "no callers"',
    async (reason) => {
      const r = await call(getBlastRadius, args, makeCtx(apiWith(blast({ downstream: [], degraded: true, reason }))));
      expect(r.isError).toBeUndefined();
      expect(sc(r)).toMatchObject({ status: 'ok', degraded: true, reason });
      expect(sc(r).next).toBeTruthy();
      expect(r.content[0]!.text).toContain('does NOT mean "no callers"');
      expect(r.content[0]!.text).not.toContain('Complete index');
    },
  );

  it('unknown/unsynced PR → pr_not_found with an actionable next (no sync attempted)', async () => {
    const api = seededApi();
    const r = await call(getBlastRadius, { ...args, pr: 999 }, makeCtx(api));
    expect(r.isError).toBe(true);
    expect(sc(r).error).toMatchObject({ code: 'pr_not_found', retryable: false });
    expect(sc(r).error.next).toContain('open the PR in DevDigest');
    expect(api.calls.some((c) => c.method === 'listPulls')).toBe(false);
  });

  it('unknown repo → repo_not_found; API down → api_unreachable-style error with next', async () => {
    const r = await call(getBlastRadius, { repo: 'nope/nope', pr: 1 }, makeCtx(seededApi()));
    expect(sc(r).error.code).toBe('repo_not_found');
    const api = apiWith(blast());
    api.failOn.getBlastRadius = new ApiHttpError(500, null, 'boom', null);
    const e = await call(getBlastRadius, args, makeCtx(api));
    expect(e.isError).toBe(true);
    expect(sc(e).error.next).toBeTruthy();
  });

  it('index cap vs response budget are reported separately', async () => {
    const callers = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, file: `src/f${i}.ts`, line: i + 1 }));
    const big = blast({
      truncated: true,
      downstream: [{ symbol: 'rateLimit', callers, callers_total: 55, endpoints_affected: [], crons_affected: [] }],
    });
    const r = await call(getBlastRadius, args, makeCtx(apiWith(big)));
    expect(sc(r).index_cap_hit).toBe(true);
    expect(sc(r).symbols[0].callers_total).toBe(55); // index cap: real total kept
    expect(sc(r).symbols[0].callers).toHaveLength(10); // concise cap
    expect(sc(r).truncation).toMatchObject({ truncated: true, reason: 'field_cap' });
    const full = await call(getBlastRadius, { ...args, detail: 'full' }, makeCtx(apiWith(big)));
    expect(sc(full).symbols[0].callers).toHaveLength(30);
  });

  it('response budget pages symbols with a continuation hint', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      symbol: `sym${String(i).padStart(2, '0')}`,
      callers: [{ name: 'x'.repeat(60), file: `src/${'d'.repeat(80)}.ts`, line: 1 }],
      callers_total: 1,
      endpoints_affected: [],
      crons_affected: [],
    }));
    const ctx = makeCtx(apiWith(blast({ downstream: many })), { config: loadConfig({ DEVDIGEST_MAX_OUTPUT_CHARS_CONCISE: '1500' } as never) });
    const r = await call(getBlastRadius, { ...args, limit: 40 }, ctx);
    expect(sc(r).truncation.truncated).toBe(true);
    expect(sc(r).pagination.next_offset).toBeGreaterThan(0);
    expect(sc(r).next).toContain('offset=');
  });

  it('unknown shas are called out', async () => {
    const r = await call(getBlastRadius, args, makeCtx(apiWith(blast({ index_sha: null, indexed_at: null, head_sha: null }))));
    expect(sc(r)).toMatchObject({ index_sha: null, head_sha: null });
    expect(r.content[0]!.text).toContain('Index revision unknown');
    expect(r.content[0]!.text).toContain('may not match its current revision');
  });
});
