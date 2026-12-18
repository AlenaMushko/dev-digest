import type { Expectation } from '@devdigest/shared';

/** Pure, deterministic scorer (spec AC-23 … AC-29).  */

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

const DIFF_PREFIX = /^(?:a\/|b\/|\.\/)/;

/** Strip one leading `a/`, `b/` or `./` (AC-23). Nothing else is touched. */
export function normalizePath(p: string): string {
  return p.replace(DIFF_PREFIX, '');
}

/** Inclusive range overlap (AC-23). */
export function rangesOverlap(
  a: { start_line: number; end_line: number },
  b: { start_line: number; end_line: number },
): boolean {
  return a.start_line <= b.end_line && b.start_line <= a.end_line;
}

function overlapLength(
  a: { start_line: number; end_line: number },
  b: { start_line: number; end_line: number },
): number {
  return Math.min(a.end_line, b.end_line) - Math.max(a.start_line, b.start_line) + 1;
}

const range = (e: Expectation) => ({ start_line: e.start_line, end_line: e.end_line ?? e.start_line });

function ratio(num: number, den: number): number | null {
  return den === 0 ? null : num / den;
}

/** `invalidCitations` = number of findings the grounding gate dropped for this case (AC-28). */
export function scoreCase(
  expectations: Expectation[],
  findings: ScorableFinding[],
  invalidCitations = 0,
): CaseScore {
  const norm = findings.map((f) => normalizePath(f.file));
  const sameLocation = (e: Expectation, fi: number) =>
    normalizePath(e.file) === norm[fi] && rangesOverlap(range(e), findings[fi]!);

  // Forbidden hits leave the candidate set before matching (AC-25).
  const forbidden = findings.map((_, fi) =>
    expectations.some((e) => e.expect === 'must_not_flag' && sameLocation(e, fi)),
  );

  const mustFind = expectations
    .map((e, index) => ({ e, index }))
    .filter((x) => x.e.expect !== 'must_not_flag');

  // Candidate findings per expectation, in the AC-24 tie-break order.
  const candidates = mustFind.map(({ e }) =>
    findings
      .map((_, fi) => fi)
      .filter((fi) => !forbidden[fi] && sameLocation(e, fi))
      .sort((x, y) => {
        const fx = findings[x]!;
        const fy = findings[y]!;
        return (
          overlapLength(range(e), fy) - overlapLength(range(e), fx) ||
          fx.start_line - fy.start_line ||
          fx.end_line - fy.end_line ||
          x - y
        );
      }),
  );

  // Kuhn augmenting paths, expectations in array order.
  const owner = new Array<number>(findings.length).fill(-1); // finding -> mustFind slot
  const tryAssign = (slot: number, seen: boolean[]): boolean => {
    for (const fi of candidates[slot]!) {
      if (seen[fi]) continue;
      seen[fi] = true;
      if (owner[fi] === -1 || tryAssign(owner[fi]!, seen)) {
        owner[fi] = slot;
        return true;
      }
    }
    return false;
  };
  for (let slot = 0; slot < mustFind.length; slot++) {
    tryAssign(slot, new Array<boolean>(findings.length).fill(false));
  }

  const pairs: CaseScore['pairs'] = [];
  const paired = new Set<number>();
  owner.forEach((slot, fi) => {
    if (slot === -1) return;
    pairs.push({ expectation_index: mustFind[slot]!.index, finding_index: fi });
    paired.add(slot);
  });
  pairs.sort((a, b) => a.expectation_index - b.expectation_index);

  const outcomes: FindingOutcome[] = findings.map((_, fi) => {
    const slot = owner[fi]!;
    return slot === -1
      ? { finding_index: fi, outcome: 'fp', forbidden_hit: forbidden[fi]!, expectation_index: null }
      : { finding_index: fi, outcome: 'tp', forbidden_hit: false, expectation_index: mustFind[slot]!.index };
  });

  const tp = pairs.length;
  const fp = findings.length - tp;
  const missed = mustFind.filter((_, slot) => !paired.has(slot)).map((x) => x.index);
  return {
    tp,
    fp,
    fn: missed.length,
    expected: mustFind.length,
    got: findings.length,
    invalid_citations: invalidCitations,
    pass: fp === 0 && missed.length === 0 && invalidCitations === 0,
    pairs,
    findings: outcomes,
    missed,
  };
}

/** Micro-average over NON-errored cases only (AC-26, AC-27); the caller filters errored ones. */
export function aggregateRun(
  scores: CaseScore[],
  grounding: { kept: number; dropped: number }[],
): RunMetrics {
  const sum = (f: (s: CaseScore) => number) => scores.reduce((n, s) => n + f(s), 0);
  const tp = sum((s) => s.tp);
  const fp = sum((s) => s.fp);
  const fn = sum((s) => s.fn);
  const kept = grounding.reduce((n, g) => n + g.kept, 0);
  const dropped = grounding.reduce((n, g) => n + g.dropped, 0);
  return {
    recall: ratio(tp, tp + fn),
    precision: ratio(tp, tp + fp),
    grounding_pass_rate: ratio(kept, kept + dropped),
    invalid_citations: dropped,
    tp,
    fp,
    fn,
    cases_passed: scores.filter((s) => s.pass).length,
    cases_total: scores.length,
  };
}
