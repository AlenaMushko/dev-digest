import type { IndexCoverage } from './types.js';

/**
 * Pure mapper from `repo_index_state.stats` to `IndexCoverage`: `false` /
 * `null` when a key is absent; availability is never inferred from hotness
 * values. Stub, implemented in T7.
 */
export function toIndexCoverage(_stats: unknown): IndexCoverage {
  throw new Error('NOT_IMPLEMENTED');
}
