/**
 * RepoIntel.getBlastRadius against real Postgres: index-only snapshot read,
 * per-symbol cap + dedup, rank-less callers, partial-index tagging and
 * snapshot consistency (state + rows from one REPEATABLE READ transaction).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createDb, type DbHandle } from '../src/db/client.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import { RepoIntelRepository } from '../src/modules/repo-intel/repository.js';
import { MAX_CALLERS_PER_SYMBOL } from '../src/modules/repo-intel/constants.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

d('repo-intel getBlastRadius (indexOnly) — real Postgres', () => {
  let pg: PgFixture;
  let second: DbHandle;
  let wsId: string;
  let svc: RepoIntelService;
  let n = 0;
  const codeIndexCalls = vi.fn();

  beforeAll(async () => {
    pg = await startPg();
    second = createDb(pg.url, { max: 2 });
    await seed(pg.handle.db);
    const [ws] = await pg.handle.db.select().from(t.workspaces);
    wsId = ws!.id;
    svc = new RepoIntelService({
      config: { repoIntelEnabled: true },
      db: pg.handle.db,
      codeIndex: {
        symbols: async () => (codeIndexCalls(), []),
        references: async () => (codeIndexCalls(), []),
      },
    } as never);
  });
  afterAll(async () => {
    await second?.close();
    await pg?.stop();
  });
  afterEach(() => vi.restoreAllMocks());

  async function newRepo(status: 'full' | 'partial' | 'failed', sha = 'sha-1'): Promise<string> {
    n += 1;
    const [r] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId: wsId, owner: 'acme', name: `blast${n}`, fullName: `acme/blast${n}` })
      .returning();
    await pg.handle.db.insert(t.repoIndexState).values({
      repoId: r!.id, lastIndexedSha: sha, indexerVersion: 1, status, filesIndexed: 3,
    });
    return r!.id;
  }
  const sym = (repoId: string, path: string, name: string, line = 1) => ({
    repoId, path, name, kind: 'function', line, endLine: line + 5, exported: true, signature: null, contentHash: 'h',
  });
  const ref = (repoId: string, fromPath: string, toSymbol: string, line: number, declFile: string | null) => ({
    repoId, fromPath, toSymbol, line, declFile, contentHash: 'h',
  });
  const rank = (repoId: string, filePath: string, r: number) => ({
    repoId, filePath, pagerank: r, hotness: 0, rank: r, percentile: 50,
  });

  it('only resolved callers count (NULL decl_file ignored); sha/indexedAt come from the state', async () => {
    const repoId = await newRepo('full', 'abc');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'alpha'), sym(repoId, 'src/c.ts', 'caller', 1)]);
    await pg.handle.db.insert(t.references).values([
      ref(repoId, 'src/c.ts', 'alpha', 3, 'src/a.ts'),
      ref(repoId, 'src/c.ts', 'alpha', 9, null),
      ref(repoId, 'src/d.ts', 'alpha', 2, null),
    ]);
    await pg.handle.db.insert(t.fileRank).values([rank(repoId, 'src/c.ts', 0.5)]);
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(r.degraded).toBe(false);
    expect(r.callers.map((c) => [c.file, c.symbol, c.viaSymbol])).toEqual([['src/c.ts', 'caller', 'alpha']]);
    expect(r.indexSha).toBe('abc');
    expect(r.indexedAt).toBeInstanceOf(Date);
    expect(r.callersTotal).toEqual({ alpha: 1 });
    expect(r.truncated).toBe(false);
    expect(codeIndexCalls).not.toHaveBeenCalled();
  });

  it('per-symbol cap: 21 callers of A + 3 of B → 20 + 3, totals pre-cap, truncated', async () => {
    const repoId = await newRepo('full');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'A', 1), sym(repoId, 'src/a.ts', 'B', 20)]);
    const refs = [];
    const ranks = [];
    for (let i = 0; i < 21; i++) {
      refs.push(ref(repoId, `src/ca${i}.ts`, 'A', 1, 'src/a.ts'));
      ranks.push(rank(repoId, `src/ca${i}.ts`, 1 + i / 100));
    }
    for (let i = 0; i < 3; i++) {
      refs.push(ref(repoId, `src/cb${i}.ts`, 'B', 1, 'src/a.ts'));
      ranks.push(rank(repoId, `src/cb${i}.ts`, 0.1));
    }
    await pg.handle.db.insert(t.references).values(refs);
    await pg.handle.db.insert(t.fileRank).values(ranks);
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(MAX_CALLERS_PER_SYMBOL).toBe(20);
    expect(r.callers.filter((c) => c.viaSymbol === 'A')).toHaveLength(20);
    expect(r.callers.filter((c) => c.viaSymbol === 'B')).toHaveLength(3);
    expect(r.callersTotal).toEqual({ A: 21, B: 3 });
    expect(r.truncated).toBe(true);
    // lowest-ranked A caller is the one cut
    expect(r.callers.some((c) => c.file === 'src/ca0.ts')).toBe(false);
  });

  it('dedupes by (file, enclosing symbol, via symbol); keeps earliest line', async () => {
    const repoId = await newRepo('full');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'A'), sym(repoId, 'src/c.ts', 'run', 1)]);
    await pg.handle.db.insert(t.references).values([
      ref(repoId, 'src/c.ts', 'A', 8, 'src/a.ts'),
      ref(repoId, 'src/c.ts', 'A', 4, 'src/a.ts'),
    ]);
    await pg.handle.db.insert(t.fileRank).values([rank(repoId, 'src/c.ts', 0.2)]);
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(r.callers).toHaveLength(1);
    expect(r.callers[0]).toMatchObject({ symbol: 'run', line: 4 });
    expect(r.callersTotal).toEqual({ A: 1 });
  });

  it('a caller without a file_rank row is still returned (rank 0)', async () => {
    const repoId = await newRepo('full');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'A')]);
    await pg.handle.db.insert(t.references).values([ref(repoId, 'src/norank.ts', 'A', 2, 'src/a.ts')]);
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(r.callers).toEqual([
      expect.objectContaining({ file: 'src/norank.ts', viaSymbol: 'A', rank: 0 }),
    ]);
  });

  it('partial index (symbols/refs only: no rank/facts/decl_file) → index_partial, never complete', async () => {
    const repoId = await newRepo('partial');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'A')]);
    await pg.handle.db.insert(t.references).values([ref(repoId, 'src/c.ts', 'A', 2, null)]);
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(r.degraded).toBe(true);
    expect(r.reason).toBe('index_partial');
    expect(r.changedSymbols).toHaveLength(1);
    expect(r.callers).toEqual([]);
  });

  it('failed index / missing state → empty degraded result, codeIndex untouched', async () => {
    const failed = await newRepo('failed');
    await pg.handle.db.insert(t.symbols).values([sym(failed, 'src/a.ts', 'A')]);
    const r = await svc.getBlastRadius(failed, ['src/a.ts'], { indexOnly: true });
    expect(r).toMatchObject({ degraded: true, reason: 'index_failed', changedSymbols: [], callers: [] });
    const [bare] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId: wsId, owner: 'acme', name: 'nostate', fullName: 'acme/nostate' })
      .returning();
    const r2 = await svc.getBlastRadius(bare!.id, ['src/a.ts'], { indexOnly: true });
    expect(r2).toMatchObject({ degraded: true, reason: 'no_data' });
    expect(codeIndexCalls).not.toHaveBeenCalled();
  });

  it('snapshot consistency: a concurrent reindex commit between statements is not visible', async () => {
    const repoId = await newRepo('full', 'old-sha');
    await pg.handle.db.insert(t.symbols).values([sym(repoId, 'src/a.ts', 'A')]);
    await pg.handle.db.insert(t.references).values([ref(repoId, 'src/c.ts', 'A', 2, 'src/a.ts')]);
    await pg.handle.db.insert(t.fileRank).values([rank(repoId, 'src/c.ts', 0.5)]);

    const original = RepoIntelRepository.prototype.getResolvedCallers;
    let fired = false;
    vi.spyOn(RepoIntelRepository.prototype, 'getResolvedCallers').mockImplementation(
      async function (this: RepoIntelRepository, ...args) {
        if (!fired) {
          fired = true;
          // Another connection commits a "reindex" AFTER the snapshot's state read.
          await second.db.delete(t.references).where(eq(t.references.repoId, repoId));
          await second.db
            .update(t.repoIndexState)
            .set({ lastIndexedSha: 'new-sha' })
            .where(eq(t.repoIndexState.repoId, repoId));
        }
        return original.apply(this, args);
      },
    );
    const r = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(fired).toBe(true);
    expect(r.indexSha).toBe('old-sha');
    expect(r.callers).toHaveLength(1); // old rows, consistent with old sha

    vi.restoreAllMocks();
    const after = await svc.getBlastRadius(repoId, ['src/a.ts'], { indexOnly: true });
    expect(after.indexSha).toBe('new-sha');
    expect(after.callers).toHaveLength(0);
  });
});
