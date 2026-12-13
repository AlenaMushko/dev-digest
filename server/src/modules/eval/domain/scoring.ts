import type { Expectation } from '@devdigest/shared';

/** Pure, deterministic scorer (spec AC-23 … AC-29). Stub: implemented in T3. */

export interface ScorableFinding {
  file: string;
  start_line: number;
  end_line: number;
}

export interface FindingOutcome {
  /** Index into the findings array given to `scoreCase`. */
  finding_index: number;
  outcome: 'tp' | 'fp';
  /** The finding overlaps a `must_not_flag` expectation (AC-25). */
  forbidden_hit: boolean;
  /** Index of the paired `must_find` expectation, `null` for an FP. */
  expectation_index: number | null;
}

export interface CaseScore {
  tp: number;
  fp: number;
  fn: number;
  /** Number of `must_find` expectations. */
  expected: number;
  /** Number of findings. */
  got: number;
  invalid_citations: number;
  pass: boolean;
  /** One-to-one pairs, ordered by expectation index. */
  pairs: { expectation_index: number; finding_index: number }[];
  findings: FindingOutcome[];
  /** Indices of unpaired `must_find` expectations (the FNs). */
  missed: number[];
}

export interface RunMetrics {
  recall: number | null;
  precision: number | null;
  grounding_pass_rate: number | null;
  invalid_citations: number;
  tp: number;
  fp: number;
  fn: number;
  cases_passed: number;
  cases_total: number;
}

export function normalizePath(_p: string): string {
  throw new Error('NOT_IMPLEMENTED');
}

export function rangesOverlap(
  _a: { start_line: number; end_line: number },
  _b: { start_line: number; end_line: number },
): boolean {
  throw new Error('NOT_IMPLEMENTED');
}

/** `invalidCitations` = number of findings the grounding gate dropped for this case (AC-28). */
export function scoreCase(
  _expectations: Expectation[],
  _findings: ScorableFinding[],
  _invalidCitations = 0,
): CaseScore {
  throw new Error('NOT_IMPLEMENTED');
}

/** Micro-average over NON-errored cases only (AC-26, AC-27); the caller filters errored ones. */
export function aggregateRun(
  _scores: CaseScore[],
  _grounding: { kept: number; dropped: number }[],
): RunMetrics {
  throw new Error('NOT_IMPLEMENTED');
}
