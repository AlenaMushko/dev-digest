import type { RankedFileRow } from '../../repo-intel/index.js';
import type { Candidate, ScoredFile } from '../types.js';

const READING_LIMIT = 10;
const CRITICAL_LIMIT = 8;

/** `score = pagerank * (1 + hotness)` desc, ties by path ascending (AC-8). Junk is already filtered upstream. */
export function rankFiles(rows: RankedFileRow[]): ScoredFile[] {
  return rows
    .map((r) => ({ path: r.path, pagerank: r.pagerank, hotness: r.hotness, score: r.pagerank * (1 + r.hotness) }))
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** One `*` wildcard match inside a single path segment; iterative, no regex (linear-ish, no backtracking blow-up). */
function matchSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** `*` = one segment part, `**` = any depth. Literal characters stay literal (untrusted globs). */
function matchGlob(globSegs: string[], dirSegs: string[]): boolean {
  // reach[j] = globSegs[0..i) can match dirSegs[0..j)
  let reach = new Array<boolean>(dirSegs.length + 1).fill(false);
  reach[0] = true;
  for (const g of globSegs) {
    const next = new Array<boolean>(dirSegs.length + 1).fill(false);
    if (g === '**') {
      let any = false;
      for (let j = 0; j <= dirSegs.length; j++) {
        any = any || reach[j]!;
        next[j] = any;
      }
    } else {
      for (let j = 0; j < dirSegs.length; j++) {
        if (reach[j] && matchSegment(g, dirSegs[j]!)) next[j + 1] = true;
      }
    }
    reach = next;
  }
  return reach[dirSegs.length]!;
}

function parseGlobs(globs: string[]): string[][] {
  const out: string[][] = [];
  for (const raw of globs) {
    if (typeof raw !== 'string' || raw.startsWith('!')) continue; // negations ignored
    const segs = raw
      .replace(/^\.\//, '')
      .replace(/\/+$/, '')
      .split('/')
      .filter((s) => s !== '' && s !== '.');
    if (segs.length > 0) out.push(segs);
  }
  return out;
}

/** At most `limit` workspace dirs by descending summed score (AC-5); `total` counts all qualifying dirs. */
export function selectWorkspaceDirs(
  globs: string[],
  ranked: ScoredFile[],
  limit: number,
): { dirs: string[]; total: number } {
  const parsed = parseGlobs(globs);
  if (parsed.length === 0) return { dirs: [], total: 0 };
  const sums = new Map<string, number>();
  const verdict = new Map<string, boolean>();
  for (const file of ranked) {
    const segs = file.path.split('/');
    for (let i = 1; i < segs.length; i++) {
      const dir = segs.slice(0, i).join('/');
      let ok = verdict.get(dir);
      if (ok === undefined) {
        const dirSegs = segs.slice(0, i);
        ok = parsed.some((g) => matchGlob(g, dirSegs));
        verdict.set(dir, ok);
      }
      if (ok) sums.set(dir, (sums.get(dir) ?? 0) + file.score);
    }
  }
  const dirs = [...sums.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([d]) => d);
  return { dirs: dirs.slice(0, limit), total: dirs.length };
}

/** READING_SET: top 10, ids `r0..r9` (AC-10). */
export function buildReadingSet(ranked: ScoredFile[]): Candidate[] {
  return ranked.slice(0, READING_LIMIT).map((f, i) => ({ id: `r${i}`, path: f.path, score: f.score }));
}

/** CRITICAL_SET: at most 8, ids `c0..c7`; endpoint / manifest-named files first, then the highest scores (AC-11). */
export function buildCriticalSet(
  ranked: ScoredFile[],
  endpointFiles: string[],
  manifestNamed: string[],
): Candidate[] {
  const named = new Set([...endpointFiles, ...manifestNamed]);
  const first = ranked.filter((f) => named.has(f.path));
  const rest = ranked.filter((f) => !named.has(f.path));
  return [...first, ...rest]
    .slice(0, CRITICAL_LIMIT)
    .map((f, i) => ({ id: `c${i}`, path: f.path, score: f.score }));
}
