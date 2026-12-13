import type { EvalCaseInput, UnifiedDiff } from '@devdigest/shared';

/** Diff-aware case validation (AC-4, AC-5, AC-6, AC-47). Stub: implemented in T4. */

export type CaseValidationCode =
  | 'invalid_expectation'
  | 'expectation_outside_diff'
  | 'contradictory_expectations'
  | 'too_large';

export type NormalizedCase = EvalCaseInput;

export type CaseValidationResult =
  | { ok: true; value: NormalizedCase }
  | { ok: false; code: CaseValidationCode; index?: number; indices?: [number, number] };

/** `diff` is the parsed (already redacted) `input_diff`. */
export function validateCase(_input: EvalCaseInput, _diff: UnifiedDiff): CaseValidationResult {
  throw new Error('NOT_IMPLEMENTED');
}
