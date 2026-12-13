import type { EvalCaseInput, Expectation, UnifiedDiff } from '@devdigest/shared';
import {
  MAX_EXPECTATIONS,
  MAX_INPUT_DIFF_BYTES,
  MAX_INPUT_FILES_BYTES,
  MAX_NAME_CHARS,
} from '../constants.js';
import { normalizePath, rangesOverlap } from './scoring.js';

/** Diff-aware case validation (AC-4, AC-5, AC-6, AC-47). Pure: no Zod, no adapters. */

export type CaseValidationCode =
  | 'invalid_expectation'
  | 'expectation_outside_diff'
  | 'contradictory_expectations'
  | 'too_large';

export type NormalizedCase = EvalCaseInput;

export type CaseValidationResult =
  | { ok: true; value: NormalizedCase }
  | { ok: false; code: CaseValidationCode; index?: number; indices?: [number, number] };

const byteLength = (s: string): number => Buffer.byteLength(s, 'utf8');

type Interval = [start: number, end: number];

/**
 * New-side lines covered by hunks, per normalised file path, as merged-run intervals
 * (same rule as `groundFindings`). Work is bounded by the diff's own line count: neither a
 * user-supplied `end_line` nor a hunk header's `newLines` is ever iterated.
 */
function hunkIntervals(diff: UnifiedDiff): Map<string, Interval[]> {
  const idx = new Map<string, Interval[]>();
  for (const f of diff.files) {
    const list = idx.get(normalizePath(f.path)) ?? [];
    for (const h of f.hunks) {
      if (h.newLineNumbers && h.newLineNumbers.length > 0) {
        let start = h.newLineNumbers[0]!;
        let prev = start;
        for (const n of h.newLineNumbers.slice(1)) {
          if (n !== prev + 1) {
            list.push([start, prev]);
            start = n;
          }
          prev = n;
        }
        list.push([start, prev]);
      } else {
        list.push([h.newStart, h.newStart + Math.max(h.newLines, 1) - 1]);
      }
    }
    idx.set(normalizePath(f.path), list);
  }
  return idx;
}

function intersects(intervals: Interval[], start: number, end: number): boolean {
  return intervals.some(([s, e]) => s <= end && start <= e);
}

/** `diff` is the parsed (already redacted) `input_diff`. */
export function validateCase(input: EvalCaseInput, diff: UnifiedDiff): CaseValidationResult {
  const expectations = input.expected_output;

  if (
    input.name.length > MAX_NAME_CHARS ||
    byteLength(input.input_diff) > MAX_INPUT_DIFF_BYTES ||
    expectations.length > MAX_EXPECTATIONS ||
    (input.input_files ?? []).reduce((n, f) => n + byteLength(f.content), 0) > MAX_INPUT_FILES_BYTES
  ) {
    return { ok: false, code: 'too_large' };
  }

  const normalized: Expectation[] = [];
  for (let i = 0; i < expectations.length; i++) {
    const e = expectations[i]!;
    const end = e.end_line ?? e.start_line;
    if (!e.file || !Number.isInteger(e.start_line) || e.start_line < 1 || end < e.start_line) {
      return { ok: false, code: 'invalid_expectation', index: i };
    }
    normalized.push({ ...e, expect: e.expect ?? 'must_find', end_line: end });
  }

  const lines = hunkIntervals(diff);
  for (let i = 0; i < normalized.length; i++) {
    const e = normalized[i]!;
    const set = lines.get(normalizePath(e.file));
    if (!set || !intersects(set, e.start_line, e.end_line!)) {
      return { ok: false, code: 'expectation_outside_diff', index: i };
    }
  }

  for (let i = 0; i < normalized.length; i++) {
    for (let j = i + 1; j < normalized.length; j++) {
      const a = normalized[i]!;
      const b = normalized[j]!;
      if (a.expect === b.expect) continue;
      if (
        normalizePath(a.file) === normalizePath(b.file) &&
        rangesOverlap({ start_line: a.start_line, end_line: a.end_line! }, { start_line: b.start_line, end_line: b.end_line! })
      ) {
        return { ok: false, code: 'contradictory_expectations', indices: [i, j] };
      }
    }
  }

  return { ok: true, value: { ...input, expected_output: normalized } };
}
