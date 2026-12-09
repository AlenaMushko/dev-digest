import type { RankedFileRow } from '../../repo-intel/types.js';
import type { Candidate, ScoredFile } from '../types.js';

/** `score = pagerank * (1 + hotness)` desc, ties by path (AC-8). Stub, implemented in T6/T8. */
export function rankFiles(_rows: RankedFileRow[]): ScoredFile[] {
  throw new Error('NOT_IMPLEMENTED');
}

/** At most `limit` workspace dirs by descending summed score (AC-5). Stub. */
export function selectWorkspaceDirs(
  _globs: string[],
  _ranked: ScoredFile[],
  _limit: number,
): { dirs: string[]; total: number } {
  throw new Error('NOT_IMPLEMENTED');
}

/** READING_SET: top 10 (AC-10). Stub. */
export function buildReadingSet(_ranked: ScoredFile[]): Candidate[] {
  throw new Error('NOT_IMPLEMENTED');
}

/** CRITICAL_SET: at most 8 (AC-11). Stub. */
export function buildCriticalSet(
  _ranked: ScoredFile[],
  _endpointFiles: string[],
  _manifestNamed: string[],
): Candidate[] {
  throw new Error('NOT_IMPLEMENTED');
}
