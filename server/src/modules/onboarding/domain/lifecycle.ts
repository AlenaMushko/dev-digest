import type {
  OnboardingLatestGeneration,
  OnboardingTour,
  OnboardingTourRecord,
} from '@devdigest/shared';
import type { OnboardingRow } from '../types.js';

/** AC-27: queued < 300 s old, or running < 150 s old, on the DB clock (`row.dbNow`). Stub, T11. */
export function isLeaseActive(_row: OnboardingRow): boolean {
  throw new Error('NOT_IMPLEMENTED');
}

/** Latest attempt as the API shows it; an expired lease reads as `failed`/`interrupted` (AC-33). Stub. */
export function deriveLatestGeneration(_row: OnboardingRow): OnboardingLatestGeneration | null {
  throw new Error('NOT_IMPLEMENTED');
}

/** Seconds left of the 60 s cooldown, `null` when none (AC-28, AC-30). Stub. */
export function cooldownRemainingSeconds(_row: OnboardingRow): number | null {
  throw new Error('NOT_IMPLEMENTED');
}

/** AC-30: tour `index_sha` differs from the current one, or `coverage.snapshot = changed`. Stub. */
export function isStale(_tour: OnboardingTourRecord | null, _currentIndexSha: string | null): boolean {
  throw new Error('NOT_IMPLEMENTED');
}

/** `null` when the stored json fails the contract (AC-36). Stub (will need the runtime contract parse). */
export function parseStoredTour(_json: unknown): OnboardingTour | null {
  throw new Error('NOT_IMPLEMENTED');
}

/** Maps a provider/timeout/config error to an error code (AC-22). Stub. */
export function classifyLlmError(
  _err: unknown,
): 'llm_schema' | 'llm_timeout' | 'llm_error' | 'no_llm_key' {
  throw new Error('NOT_IMPLEMENTED');
}
