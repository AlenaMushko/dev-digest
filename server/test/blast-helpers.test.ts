import { describe, it, expect } from 'vitest';
import { BlastRadius } from '@devdigest/shared';
import { toBlastRadius } from '../src/modules/blast/helpers.js';
import type { BlastResult } from '../src/modules/repo-intel/types.js';

const base: BlastResult = {
  changedSymbols: [
    { file: 'a.ts', name: 'alpha', kind: 'function' },
    { file: 'a.ts', name: 'beta', kind: 'function' },
    { file: 'a.ts', name: 'unused', kind: 'function' },
  ],
  callers: [
    { file: 'x.ts', symbol: 'xs', viaSymbol: 'alpha', line: 3, rank: 0.9 },
    { file: 'y.ts', symbol: 'ys', viaSymbol: 'alpha', line: 5, rank: 0.5 },
    { file: 'y.ts', symbol: 'ys', viaSymbol: 'beta', line: 6, rank: 0.5 },
  ],
  impactedEndpoints: [],
  factsByFile: {
    'x.ts': { endpoints: ['GET /x'], crons: [] },
    'y.ts': { endpoints: ['GET /x', 'POST /y'], crons: ['nightly'] },
  },
  degraded: false,
  indexSha: 'abc',
  indexedAt: new Date('2026-12-01T10:00:00Z'),
  callersTotal: { alpha: 2, beta: 1 },
  truncated: false,
};

describe('toBlastRadius', () => {
  it('groups by symbol, attributes endpoints/crons per caller file, parses against the contract', () => {
    const r = toBlastRadius(base, 'head1');
    expect(() => BlastRadius.parse(r)).not.toThrow();
    expect(r.downstream.map((d) => d.symbol)).toEqual(['alpha', 'beta']);
    expect(r.downstream[0]).toMatchObject({
      callers_total: 2,
      endpoints_affected: ['GET /x', 'POST /y'],
      crons_affected: ['nightly'],
    });
    expect(r.downstream[1]!.endpoints_affected).toEqual(['GET /x', 'POST /y']);
  });

  it('stats: impacted symbols, Σ callers_total, DISTINCT endpoints/crons; no empty downstream entries', () => {
    const r = toBlastRadius(base, null);
    expect(r.stats).toEqual({ symbols: 2, callers: 3, endpoints: 2, crons: 1 });
    expect(r.changed_symbols).toHaveLength(3); // file-level, includes `unused`
    expect(r.downstream.find((d) => d.symbol === 'unused')).toBeUndefined();
  });

  it('callers_total is the pre-cap count and truncated is passed through', () => {
    const r = toBlastRadius({ ...base, callersTotal: { alpha: 25, beta: 1 }, truncated: true }, 'h');
    expect(r.downstream[0]).toMatchObject({ symbol: 'alpha', callers_total: 25 });
    expect(r.downstream[0]!.callers).toHaveLength(2);
    expect(r.truncated).toBe(true);
    expect(r.stats.callers).toBe(26);
  });

  it('complete index with no callers is NOT degraded; incomplete index carries its reason', () => {
    const none = toBlastRadius({ ...base, callers: [], callersTotal: {} }, 'h');
    expect(none).toMatchObject({ degraded: false, reason: null, downstream: [] });
    const partial = toBlastRadius({ ...base, callers: [], callersTotal: {}, degraded: true, reason: 'index_partial' }, 'h');
    expect(partial).toMatchObject({ degraded: true, reason: 'index_partial' });
    expect(partial.summary).toContain('index_partial');
  });

  it('no index → null provenance and a stable shape', () => {
    const r = toBlastRadius(
      { ...base, callers: [], callersTotal: {}, changedSymbols: [], degraded: true, reason: 'no_data', indexSha: null, indexedAt: null },
      null,
    );
    expect(r).toMatchObject({ index_sha: null, indexed_at: null, head_sha: null, reason: 'no_data' });
    expect(() => BlastRadius.parse(r)).not.toThrow();
  });

  it('is deterministic: ties on callers_total order by symbol name', () => {
    const r = toBlastRadius(
      { ...base, callers: [
        { file: 'x.ts', symbol: 'xs', viaSymbol: 'zeta', line: 1, rank: 1 },
        { file: 'x.ts', symbol: 'xs', viaSymbol: 'alpha', line: 2, rank: 1 },
      ], callersTotal: { zeta: 1, alpha: 1 } },
      'h',
    );
    expect(r.downstream.map((d) => d.symbol)).toEqual(['alpha', 'zeta']);
  });
});
