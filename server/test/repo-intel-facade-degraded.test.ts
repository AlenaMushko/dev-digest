import { describe, it, expect, vi } from 'vitest';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import type { BlastSnapshot, RepoBasics } from '../src/modules/repo-intel/repository.js';
import type { IndexState } from '../src/modules/repo-intel/types.js';

/**
 * T1.4 — Facade degraded contract (acceptance #10).
 *
 * When `repoIntelEnabled=false` (opt-out; the default is now ON), every facade
 * method MUST return a safe degraded value WITHOUT throwing. Consumers (run-executor,
 * blast, hooks) downgrade to their pre-T1.3 behavior on these returns; if any
 * method threw or returned malformed shape, every consumer would crash.
 *
 * No Postgres, no clone. The service's `repo` (RepoIntelRepository) is patched
 * to return null/[] so we exercise the degraded paths cleanly.
 */

function buildDegradedService(opts: {
  flag: boolean;
  basics?: RepoBasics | null;
  indexStateRow?: IndexState | null;
}): RepoIntelService {
  const container = {
    config: { repoIntelEnabled: opts.flag },
    db: {} as never,
    // codeIndex is reached by getBlastRadius; we stub minimal behaviour.
    codeIndex: {
      symbols: async () => [],
      references: async () => [],
    } as never,
  } as never;
  const svc = new RepoIntelService(container);
  (svc as unknown as { repo: Record<string, unknown> }).repo = {
    getRepoBasics: async () => opts.basics ?? null,
    tryGetIndexState: async () => opts.indexStateRow ?? null,
    getCachedSymbols: async () => [],
    getCachedSymbolsForFiles: async () => [],
    getCachedReferencesTo: async () => [],
  };
  return svc;
}

describe('RepoIntel facade — degraded contract (flag off)', () => {
  it('getUnresolvedReferences → [] when repoIntelEnabled=false', async () => {
    const svc = buildDegradedService({ flag: false });
    await expect(svc.getUnresolvedReferences('r1', ['a.ts'])).resolves.toEqual([]);
  });

  it('getCallerSignatures → [] when repoIntelEnabled=false', async () => {
    const svc = buildDegradedService({ flag: false });
    await expect(svc.getCallerSignatures('r1', ['a.ts'])).resolves.toEqual([]);
  });

  it('getBlastRadius → degraded-but-valid shape (never throws)', async () => {
    const svc = buildDegradedService({ flag: false, basics: null });
    const blast = await svc.getBlastRadius('r1', ['a.ts']);
    // Shape (every key present, arrays where arrays go) — consumers assume this.
    expect(Array.isArray(blast.changedSymbols)).toBe(true);
    expect(Array.isArray(blast.callers)).toBe(true);
    expect(Array.isArray(blast.impactedEndpoints)).toBe(true);
    expect(blast.degraded).toBe(true);
    // reason is one of the documented DegradedReason values
    expect(['flag_off', 'no_data', 'index_failed', 'index_partial', 'repo_too_large'])
      .toContain(blast.reason);
  });

  it('getIndexState → degraded row (never throws) when no row exists', async () => {
    const svc = buildDegradedService({ flag: false, indexStateRow: null });
    const state = await svc.getIndexState('r1');
    // Always-present fields the UI / dashboard rely on (client bind).
    expect(state.repoId).toBe('r1');
    expect(state.status).toBe('degraded');
    expect(state.filesIndexed).toBe(0);
    expect(state.filesSkipped).toBe(0);
    expect(state.lastIndexedSha).toBe(''); // empty string, not undefined — JSON-safe
    expect(state.indexerVersion).toBeGreaterThanOrEqual(1);
    expect(state.updatedAt instanceof Date).toBe(true);
    expect(state.degraded).toBe(true);
  });

  it('getRepoMap → degraded ({ text:"", tokens:0, cached:false, degraded:true })', async () => {
    const svc = buildDegradedService({ flag: false });
    const map = await svc.getRepoMap('r1');
    expect(map.text).toBe('');
    expect(map.tokens).toBe(0);
    expect(map.cached).toBe(false);
    expect(map.degraded).toBe(true);
  });

  it('getFileRank / getSymbolsInFiles / getConventionSamples / getTopFilesByRank / getCriticalPaths → []', async () => {
    const svc = buildDegradedService({ flag: false });
    await expect(svc.getFileRank('r1', ['a.ts'])).resolves.toEqual([]);
    await expect(svc.getSymbolsInFiles('r1', ['a.ts'])).resolves.toEqual([]);
    await expect(svc.getConventionSamples('r1', 12)).resolves.toEqual([]);
    await expect(svc.getTopFilesByRank('r1', 7)).resolves.toEqual([]);
    await expect(svc.getCriticalPaths('r1')).resolves.toEqual([]);
  });

  it('indexRepo / refreshIndex → degraded T1 skeleton (never throws)', async () => {
    const svc = buildDegradedService({ flag: false });
    const a = await svc.indexRepo('r1');
    const b = await svc.refreshIndex('r1');
    expect(a.status).toBe('degraded');
    expect(b.status).toBe('degraded');
    expect(a.filesIndexed).toBe(0);
    expect(b.filesIndexed).toBe(0);
  });
});

describe('RepoIntel facade — degraded contract (flag on, but no data)', () => {
  it('getCallerSignatures with no clone → [] (graceful degrade, no throw)', async () => {
    const svc = buildDegradedService({ flag: true, basics: { id: 'r1', owner: 'a', name: 'b', clonePath: null } });
    await expect(svc.getCallerSignatures('r1', ['a.ts'])).resolves.toEqual([]);
  });

  it('getUnresolvedReferences with no clone → []', async () => {
    const svc = buildDegradedService({ flag: true, basics: { id: 'r1', owner: 'a', name: 'b', clonePath: null } });
    await expect(svc.getUnresolvedReferences('r1', ['a.ts'])).resolves.toEqual([]);
  });

  it('getCallerSignatures with empty changedFiles → []', async () => {
    const svc = buildDegradedService({ flag: true, basics: { id: 'r1', owner: 'a', name: 'b', clonePath: '/tmp' } });
    await expect(svc.getCallerSignatures('r1', [])).resolves.toEqual([]);
  });
});

/** Blast: precise reasons + indexOnly guarantees (no Postgres, no clone). */
function buildBlastService(opts: {
  flag?: boolean;
  snapshot?: Partial<BlastSnapshot> | null;
}) {
  const symbols = vi.fn(async () => []);
  const references = vi.fn(async () => []);
  const getRepoBasics = vi.fn(async () => ({
    id: 'r1', owner: 'a', name: 'b', defaultBranch: 'main', clonePath: '/tmp/none',
  }));
  const container = {
    config: { repoIntelEnabled: opts.flag ?? true },
    db: {} as never,
    codeIndex: { symbols, references } as never,
  } as never;
  const svc = new RepoIntelService(container);
  const readBlastSnapshot = vi.fn(async () => ({
    state: null,
    declRows: [],
    callerRows: [],
    callerSymRows: [],
    facts: [],
    ...(opts.snapshot ?? {}),
  }));
  (svc as unknown as { repo: Record<string, unknown> }).repo = { getRepoBasics, readBlastSnapshot };
  return { svc, symbols, references, getRepoBasics, readBlastSnapshot };
}

function stateRow(status: IndexState['status'], lastIndexedSha = 'abc123'): IndexState {
  return {
    repoId: 'r1', status, filesIndexed: 1, filesSkipped: 0, durationMs: 0,
    lastIndexedSha, indexerVersion: 1, updatedAt: new Date('2026-01-02T03:04:05Z'),
  };
}

describe('RepoIntel.getBlastRadius — precise reasons', () => {
  it('flag off → flag_off (default path, ripgrep fallback)', async () => {
    const { svc, readBlastSnapshot } = buildBlastService({ flag: false });
    const r = await svc.getBlastRadius('r1', ['a.ts']);
    expect(r).toMatchObject({ degraded: true, reason: 'flag_off', indexSha: null, truncated: false });
    expect(readBlastSnapshot).not.toHaveBeenCalled();
  });

  it('no index row → no_data', async () => {
    const { svc } = buildBlastService({ snapshot: { state: null } });
    expect((await svc.getBlastRadius('r1', ['a.ts'])).reason).toBe('no_data');
  });

  it('failed → index_failed; degraded → no_data', async () => {
    const failed = buildBlastService({ snapshot: { state: stateRow('failed') } });
    expect((await failed.svc.getBlastRadius('r1', ['a.ts'])).reason).toBe('index_failed');
    const degraded = buildBlastService({ snapshot: { state: stateRow('degraded') } });
    expect((await degraded.svc.getBlastRadius('r1', ['a.ts'])).reason).toBe('no_data');
  });

  it('partial → data + degraded:true, reason index_partial (even with no callers)', async () => {
    const { svc } = buildBlastService({ snapshot: { state: stateRow('partial') } });
    const r = await svc.getBlastRadius('r1', ['a.ts']);
    expect(r).toMatchObject({ degraded: true, reason: 'index_partial', indexSha: 'abc123' });
    expect(r.indexedAt).toEqual(new Date('2026-01-02T03:04:05Z'));
  });

  it('full → degraded:false, no reason; last_indexed_sha "" → indexSha null', async () => {
    const { svc } = buildBlastService({ snapshot: { state: stateRow('full', '') } });
    const r = await svc.getBlastRadius('r1', ['a.ts']);
    expect(r.degraded).toBe(false);
    expect(r.reason).toBeUndefined();
    expect(r.indexSha).toBeNull();
  });
});

describe('RepoIntel.getBlastRadius — indexOnly never touches codeIndex / clone', () => {
  for (const [label, snapshot, flag, reason] of [
    ['no state', { state: null }, true, 'no_data'],
    ['failed', { state: stateRow('failed') }, true, 'index_failed'],
    ['flag off', { state: null }, false, 'flag_off'],
  ] as const) {
    it(`${label} → empty + ${reason}, 0 codeIndex calls, no clone lookup`, async () => {
      const { svc, symbols, references, getRepoBasics } = buildBlastService({ flag, snapshot });
      const r = await svc.getBlastRadius('r1', ['a.ts'], { indexOnly: true });
      expect(r).toMatchObject({ degraded: true, reason, changedSymbols: [], callers: [] });
      expect(symbols).not.toHaveBeenCalled();
      expect(references).not.toHaveBeenCalled();
      expect(getRepoBasics).not.toHaveBeenCalled();
    });
  }

  it('default (non-indexOnly) with no index still uses the ripgrep fallback', async () => {
    const { svc, symbols } = buildBlastService({ snapshot: { state: null } });
    await svc.getBlastRadius('r1', ['a.ts']);
    expect(symbols).toHaveBeenCalledTimes(1);
  });
});
