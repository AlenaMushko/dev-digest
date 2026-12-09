import { describe, it, expect } from 'vitest';
import {
  rankFiles,
  buildReadingSet,
  buildCriticalSet,
} from '../src/modules/onboarding/domain/ranking.js';
import { toIndexCoverage } from '../src/modules/repo-intel/coverage.js';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import type { OnboardingSnapshot, RankedFileRow } from '../src/modules/repo-intel/types.js';
import type { ScoredFile } from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-8..AC-11, AC-20 (flag off), EC-16, EC-23. */

function scored(path: string, score: number): ScoredFile {
  return { path, pagerank: score, hotness: 0, score };
}

function manyScored(n: number): ScoredFile[] {
  // descending scores, unique
  return Array.from({ length: n }, (_, i) => scored(`src/f${String(i).padStart(3, '0')}.ts`, 1 - i / 1000));
}

describe('rankFiles', () => {
  it('AC-8 orders by pagerank x (1 + hotness) descending, ties by path ascending', () => {
    const rows: RankedFileRow[] = [
      { path: 'src/low.ts', pagerank: 0.1, hotness: 0 }, // 0.1
      { path: 'src/hot.ts', pagerank: 0.5, hotness: 1 }, // 1.0
      { path: 'src/b-tie.ts', pagerank: 0.5, hotness: 0 }, // 0.5
      { path: 'src/a-tie.ts', pagerank: 0.25, hotness: 1 }, // 0.5
      { path: 'src/top.ts', pagerank: 0.6, hotness: 0.5 }, // 0.9 (tie with hot.ts)
    ];
    const ranked = rankFiles(rows);
    expect(ranked.map((r) => r.path)).toEqual([
      'src/hot.ts',
      'src/top.ts',
      'src/a-tie.ts',
      'src/b-tie.ts',
      'src/low.ts',
    ]);
    const hot = ranked.find((r) => r.path === 'src/hot.ts')!;
    expect(hot.score).toBeCloseTo(1.0, 10);
    expect(hot.pagerank).toBe(0.5);
    expect(hot.hotness).toBe(1);
  });

  it('EC-16 (AC-9) hotness all zero (today) gives pure PageRank order', () => {
    const ranked = rankFiles([
      { path: 'a.ts', pagerank: 0.2, hotness: 0 },
      { path: 'b.ts', pagerank: 0.7, hotness: 0 },
      { path: 'c.ts', pagerank: 0.4, hotness: 0 },
    ]);
    expect(ranked.map((r) => r.path)).toEqual(['b.ts', 'c.ts', 'a.ts']);
    expect(ranked.map((r) => r.score)).toEqual([0.7, 0.4, 0.2]);
  });

  it('AC-7 the same rows twice give the same order', () => {
    const rows: RankedFileRow[] = manyScored(30).map((f) => ({ path: f.path, pagerank: 0.5, hotness: 0 }));
    expect(rankFiles(rows)).toEqual(rankFiles([...rows]));
    expect(rankFiles(rows).map((r) => r.path)).toEqual([...rows.map((r) => r.path)].sort());
  });
});

describe('buildReadingSet', () => {
  it('AC-10 is the top 10 of the AC-8 order', () => {
    const ranked = manyScored(25);
    const set = buildReadingSet(ranked);
    expect(set.map((c) => c.path)).toEqual(ranked.slice(0, 10).map((r) => r.path));
    expect(set[0]!.score).toBe(ranked[0]!.score);
  });

  it('AC-10 returns every file when fewer than 10 are ranked', () => {
    expect(buildReadingSet(manyScored(4)).length).toBe(4);
    expect(buildReadingSet([])).toEqual([]);
  });

  it('AC-10 candidate ids are unique so a model explanation can be keyed by id', () => {
    const ids = buildReadingSet(manyScored(15)).map((c) => c.id);
    expect(new Set(ids).size).toBe(10);
  });
});

describe('buildCriticalSet', () => {
  it('AC-11 lists endpoint and manifest-named files first (rank order), then the next highest-score files, max 8', () => {
    const ranked = manyScored(20); // f000 highest ... f019 lowest
    const endpointFiles = ['src/f012.ts', 'src/f005.ts'];
    const manifestNamed = ['src/f009.ts'];
    const set = buildCriticalSet(ranked, endpointFiles, manifestNamed);
    expect(set.map((c) => c.path)).toEqual([
      'src/f005.ts',
      'src/f009.ts',
      'src/f012.ts',
      'src/f000.ts',
      'src/f001.ts',
      'src/f002.ts',
      'src/f003.ts',
      'src/f004.ts',
    ]);
  });

  it('AC-11 ignores endpoint or manifest files that are not in the ranked set and never repeats a file', () => {
    const ranked = manyScored(12);
    const set = buildCriticalSet(ranked, ['src/missing.ts', 'src/f003.ts'], ['src/f003.ts', '../../etc/passwd']);
    const paths = set.map((c) => c.path);
    expect(paths).not.toContain('src/missing.ts');
    expect(paths).not.toContain('../../etc/passwd');
    expect(paths[0]).toBe('src/f003.ts');
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.length).toBe(8);
  });

  it('AC-11 a file may be in both CRITICAL_SET and READING_SET', () => {
    const ranked = manyScored(20);
    const critical = buildCriticalSet(ranked, [], []).map((c) => c.path);
    const reading = buildReadingSet(ranked).map((c) => c.path);
    expect(critical.filter((p) => reading.includes(p)).length).toBeGreaterThan(0);
  });

  it('EC-23 (AC-11) many endpoint files never exceed the caps (critical 8, reading 10)', () => {
    const ranked = manyScored(100);
    const endpointFiles = ranked.map((r) => r.path);
    expect(buildCriticalSet(ranked, endpointFiles, []).length).toBe(8);
    expect(buildReadingSet(ranked).length).toBe(10);
  });
});

describe('toIndexCoverage', () => {
  it('AC-9 maps the four stats keys', () => {
    expect(
      toIndexCoverage({ hotnessAvailable: true, totalCandidates: 5200, bounded: 200, skippedTooLarge: 3 }),
    ).toEqual({ hotnessAvailable: true, totalCandidates: 5200, bounded: 200, skippedTooLarge: 3 });
  });

  it('AC-9 hotnessAvailable false and absent both give false; absent counters give null', () => {
    const empty = { hotnessAvailable: false, totalCandidates: null, bounded: null, skippedTooLarge: null };
    expect(toIndexCoverage({ hotnessAvailable: false })).toEqual(empty);
    expect(toIndexCoverage({})).toEqual(empty);
    expect(toIndexCoverage(null)).toEqual(empty);
    expect(toIndexCoverage(undefined)).toEqual(empty);
  });

  it('AC-9 an incremental refresh (no bounded / totalCandidates) gives null, not 0', () => {
    const cov = toIndexCoverage({ hotnessAvailable: false, skippedTooLarge: 0 });
    expect(cov.bounded).toBeNull();
    expect(cov.totalCandidates).toBeNull();
    expect(cov.skippedTooLarge).toBe(0);
  });

  it('AC-9 availability is only the literal true flag, never inferred from hotness values', () => {
    expect(toIndexCoverage({ hotnessAvailable: 'true' }).hotnessAvailable).toBe(false);
    expect(toIndexCoverage({ hotnessAvailable: 1 }).hotnessAvailable).toBe(false);
    // flag true while every stored hotness is 0 stays true (stats carry no hotness values)
    expect(toIndexCoverage({ hotnessAvailable: true, bounded: 0 }).hotnessAvailable).toBe(true);
    // hotness values in stats must not flip an absent flag
    expect(toIndexCoverage({ hotness: [3, 4, 5] }).hotnessAvailable).toBe(false);
  });
});

function buildService(opts: {
  flag?: boolean;
  stats?: Record<string, unknown> | null;
  snapshot?: OnboardingSnapshot;
}) {
  const touched: string[] = [];
  const container = new Proxy(
    { config: { repoIntelEnabled: opts.flag ?? true }, db: {} },
    {
      get(target, prop) {
        if (prop === 'git' || prop === 'github') touched.push(String(prop));
        return (target as Record<string | symbol, unknown>)[prop];
      },
    },
  );
  const svc = new RepoIntelService(container as never);
  touched.length = 0; // constructor access is not the call under test
  (svc as unknown as { repo: Record<string, unknown> }).repo = {
    getIndexStats: async () => opts.stats ?? null,
    readOnboardingSnapshot: async () => opts.snapshot,
  };
  return { svc, touched };
}

describe('RepoIntelService.getIndexCoverage', () => {
  it('AC-9 returns the four keys from repo_index_state.stats', async () => {
    const { svc } = buildService({
      stats: { hotnessAvailable: false, totalCandidates: 5100, bounded: 100, skippedTooLarge: 2, other: 'ignored' },
    });
    await expect(svc.getIndexCoverage('r1')).resolves.toEqual({
      hotnessAvailable: false,
      totalCandidates: 5100,
      bounded: 100,
      skippedTooLarge: 2,
    });
  });

  it('AC-9 a repo with no index row gives false / null (never throws)', async () => {
    const { svc } = buildService({ stats: null });
    await expect(svc.getIndexCoverage('r1')).resolves.toEqual({
      hotnessAvailable: false,
      totalCandidates: null,
      bounded: null,
      skippedTooLarge: null,
    });
  });

  it('EC-16 (AC-9) hotnessAvailable absent: coverage is false and no git or GitHub call is made', async () => {
    const { svc, touched } = buildService({ stats: { bounded: 0 } });
    const cov = await svc.getIndexCoverage('r1');
    expect(cov.hotnessAvailable).toBe(false);
    expect(cov.bounded).toBe(0);
    expect(touched).toEqual([]);
  });
});

describe('RepoIntelService.getOnboardingSnapshot', () => {
  const snapshot: OnboardingSnapshot = {
    flagOn: true,
    indexStatus: 'full',
    indexReason: null,
    indexSha: 'abc123',
    filesIndexed: 5,
    coverage: { hotnessAvailable: false, totalCandidates: null, bounded: 0, skippedTooLarge: 0 },
    files: [
      { path: 'src/server.ts', pagerank: 0.5, hotness: 0 },
      { path: 'src/server.test.ts', pagerank: 0.9, hotness: 0 },
      { path: 'db/migrations/0001_init.ts', pagerank: 0.8, hotness: 0 },
      { path: 'vitest.config.ts', pagerank: 0.7, hotness: 0 },
      { path: 'src/types.d.ts', pagerank: 0.6, hotness: 0 },
    ],
    edges: [],
    facts: [],
  };

  it('AC-8 excludes tests, configs and migrations from the ranked files (same junk rule as getTopFilesByRank)', async () => {
    const { svc } = buildService({ snapshot });
    const snap = await svc.getOnboardingSnapshot('r1');
    expect(snap.files.map((f) => f.path)).toEqual(['src/server.ts']);
    expect(snap.indexSha).toBe('abc123');
    expect(snap.indexStatus).toBe('full');
  });

  it('AC-20 REPO_INTEL_ENABLED off gives flagOn false, status none and no rows (facts-only tour)', async () => {
    const { svc, touched } = buildService({ flag: false, snapshot });
    const snap = await svc.getOnboardingSnapshot('r1');
    expect(snap.flagOn).toBe(false);
    expect(snap.indexStatus).toBe('none');
    expect(snap.files).toEqual([]);
    expect(snap.edges).toEqual([]);
    expect(snap.facts).toEqual([]);
    expect(touched).toEqual([]);
  });
});
