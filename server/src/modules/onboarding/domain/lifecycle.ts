// Deliberate exception (plan T10): this domain file imports the runtime zod schemas from
// @devdigest/shared and the platform error classes, because locked tests import
// `parseStoredTour` / `classifyLlmError` from here.
import {
  OnboardingCoverage,
  OnboardingTour as OnboardingTourSchema,
  type OnboardingLatestGeneration,
  type OnboardingTour,
  type OnboardingTourRecord,
} from '@devdigest/shared';
import { ConfigError, ExternalServiceError } from '../../../platform/errors.js';
import { TimeoutError } from '../../../platform/resilience.js';
import { COOLDOWN_SECONDS, QUEUED_LEASE_SECONDS, RUNNING_LEASE_SECONDS } from '../constants.js';
import type { OnboardingRow } from '../types.js';

const ageSeconds = (row: OnboardingRow, from: Date | null): number =>
  (row.dbNow.getTime() - (from ?? row.dbNow).getTime()) / 1000;

/** AC-27: queued < 300 s old, or running < 150 s old, on the DB clock (`row.dbNow`). */
export function isLeaseActive(row: OnboardingRow): boolean {
  if (row.status === 'queued') {
    return row.requestedAt !== null && ageSeconds(row, row.requestedAt) < QUEUED_LEASE_SECONDS;
  }
  if (row.status === 'running') {
    const from = row.startedAt ?? row.requestedAt;
    return from !== null && ageSeconds(row, from) < RUNNING_LEASE_SECONDS;
  }
  return false;
}

const isExpiredLease = (row: OnboardingRow): boolean =>
  (row.status === 'queued' || row.status === 'running') && !isLeaseActive(row);

/** Latest attempt as the API shows it; an expired lease reads as `failed`/`interrupted`, no write (AC-33). */
export function deriveLatestGeneration(row: OnboardingRow): OnboardingLatestGeneration | null {
  if (!row.generationId || !row.status || !row.requestedAt) return null;
  const expired = isExpiredLease(row);
  const coverage = OnboardingCoverage.safeParse(row.attemptCoverage);
  return {
    generation_id: row.generationId,
    status: expired ? 'failed' : row.status,
    error: expired ? 'interrupted' : row.error,
    requested_at: row.requestedAt.toISOString(),
    started_at: row.startedAt ? row.startedAt.toISOString() : null,
    finished_at: expired ? null : row.finishedAt ? row.finishedAt.toISOString() : null,
    model: row.attemptModel,
    tokens_in: row.attemptTokensIn,
    tokens_out: row.attemptTokensOut,
    coverage: coverage.success ? coverage.data : null,
  };
}

/** Seconds left of the 60 s cooldown, `null` when none (AC-28, AC-30). */
export function cooldownRemainingSeconds(row: OnboardingRow): number | null {
  if (!row.generationId || !row.status || !row.requestedAt) return null;
  if (row.error === 'interrupted' || row.error === 'enqueue_failed') return null;
  if (isExpiredLease(row)) return null;
  const remaining = COOLDOWN_SECONDS - ageSeconds(row, row.requestedAt);
  return remaining > 0 ? Math.ceil(remaining) : null;
}

/** AC-30: tour `index_sha` differs from the current one (empty -> null), or `coverage.snapshot = changed`. */
export function isStale(tour: OnboardingTourRecord | null, currentIndexSha: string | null): boolean {
  if (!tour) return false;
  const current = currentIndexSha === '' ? null : currentIndexSha;
  return tour.index_sha !== current || tour.coverage.snapshot === 'changed';
}

/** `null` when the stored json fails the contract (AC-36); never throws. */
export function parseStoredTour(json: unknown): OnboardingTour | null {
  const parsed = OnboardingTourSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** Maps a provider/timeout/config error to an error code (AC-22). */
export function classifyLlmError(
  err: unknown,
): 'llm_schema' | 'llm_timeout' | 'llm_error' | 'no_llm_key' {
  if (err instanceof ConfigError) return 'no_llm_key';
  if (err instanceof TimeoutError) return 'llm_timeout';
  if (err instanceof ExternalServiceError) {
    const d = err.details;
    if (d !== null && typeof d === 'object' && 'raw' in d) return 'llm_schema';
  }
  return 'llm_error';
}
