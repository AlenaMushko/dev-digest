import type { IndexCoverage } from './types.js';

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * Pure mapper from `repo_index_state.stats` to `IndexCoverage`: `false` /
 * `null` when a key is absent (an incremental refresh drops `bounded` and
 * `totalCandidates`); availability is the literal `true` flag, never inferred
 * from hotness values.
 */
export function toIndexCoverage(stats: unknown): IndexCoverage {
  const s = stats && typeof stats === 'object' ? (stats as Record<string, unknown>) : {};
  return {
    hotnessAvailable: s.hotnessAvailable === true,
    totalCandidates: num(s.totalCandidates),
    bounded: num(s.bounded),
    skippedTooLarge: num(s.skippedTooLarge),
  };
}
