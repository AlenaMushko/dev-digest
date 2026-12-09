import type { OnboardingCoverage, OnboardingTour } from '@devdigest/shared';
import type { Facts, TourInput } from '../types.js';

/** Assembles the five sections and coverage; skeleton when `grounded` is null (AC-19..AC-22). Stub, T11. */
export function buildTour(_input: TourInput): { tour: OnboardingTour; coverage: OnboardingCoverage } {
  throw new Error('NOT_IMPLEMENTED');
}

/** Deterministic facts summary used as the architecture body fallback. Stub. */
export function factsSummaryMd(_facts: Facts): string {
  throw new Error('NOT_IMPLEMENTED');
}
