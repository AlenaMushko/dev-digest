import { describe, it, expect } from 'vitest';
import { EvalCaseInput, ExpectationSchema, type Expectation } from '@devdigest/shared';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { validateCase } from '../src/modules/eval/domain/case-validation.js';

/**
 * Case validation (spec AC-4, AC-5, AC-6, AC-47). Diff fixture: src/a.ts new-side
 * lines 10-13 (line 11 added), src/b.ts new-side lines 1-3 (line 2 added).
 */

const DIFF_TEXT = [
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -1,2 +1,3 @@',
  ' b1',
  '+b2',
  ' b3',
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,3 +10,4 @@',
  ' line10',
  '+added11',
  ' line12',
  ' line13',
].join('\n');
const diff = parseUnifiedDiff(DIFF_TEXT);

const must = (file: string, start: number, end?: number): Expectation => ({
  expect: 'must_find',
  file,
  start_line: start,
  ...(end === undefined ? {} : { end_line: end }),
});
const mustNot = (file: string, start: number, end?: number): Expectation => ({
  expect: 'must_not_flag',
  file,
  start_line: start,
  ...(end === undefined ? {} : { end_line: end }),
});
const caseOf = (expected_output: Expectation[], over: Record<string, unknown> = {}) => ({
  name: 'case-1',
  input_diff: DIFF_TEXT,
  input_files: null,
  input_meta: null,
  expected_output,
  ...over,
});

describe('AC-4 expectation shape', () => {
  it('AC-4 defaults expect to must_find and leaves end_line optional', () => {
    const e = ExpectationSchema.parse({ file: 'src/a.ts', start_line: 10 });
    // missing `expect` means must_find
    expect(e.expect).toBe('must_find');
    // end_line stays absent; consumers default it to start_line
    expect(e.end_line).toBeUndefined();
  });

  it('AC-4 rejects an empty file, start_line below 1 and end_line before start_line', () => {
    // empty file path
    expect(ExpectationSchema.safeParse({ file: '', start_line: 1 }).success).toBe(false);
    // start_line 0 is below the minimum of 1
    expect(ExpectationSchema.safeParse({ file: 'a.ts', start_line: 0 }).success).toBe(false);
    // end_line 4 < start_line 5
    expect(ExpectationSchema.safeParse({ file: 'a.ts', start_line: 5, end_line: 4 }).success).toBe(false);
    // end_line equal to start_line is fine
    expect(ExpectationSchema.safeParse({ file: 'a.ts', start_line: 5, end_line: 5 }).success).toBe(true);
    // an unknown expect kind is rejected
    expect(ExpectationSchema.safeParse({ expect: 'maybe', file: 'a.ts', start_line: 5 }).success).toBe(false);
  });

  it('AC-4 accepts an empty expected_output as "a clean diff"', () => {
    const r = validateCase(caseOf([]) as never, diff);
    // an empty array is valid
    expect(r.ok).toBe(true);
  });

  it('AC-4 fills end_line with start_line in the normalised value', () => {
    const r = validateCase(caseOf([must('src/a.ts', 11)]) as never, diff);
    // validation succeeds
    expect(r.ok).toBe(true);
    // the normalised expectation covers exactly line 11
    expect(r.ok && r.value.expected_output[0]).toMatchObject({ start_line: 11, end_line: 11 });
  });

  it('AC-4 rejects an expectation whose end_line is before start_line with its index', () => {
    const bad = { expect: 'must_find', file: 'src/a.ts', start_line: 12, end_line: 10 } as Expectation;
    const r = validateCase(caseOf([must('src/a.ts', 11), bad]) as never, diff);
    // the second expectation (index 1) is the invalid one
    expect(r).toEqual({ ok: false, code: 'invalid_expectation', index: 1 });
  });
});

describe('AC-5 expectations must lie inside the diff', () => {
  it('AC-5 rejects an expectation for a file that is not in the diff, with its index', () => {
    const r = validateCase(caseOf([must('src/a.ts', 11), must('src/missing.ts', 1)]) as never, diff);
    // index 1 points at a file the diff does not contain
    expect(r).toEqual({ ok: false, code: 'expectation_outside_diff', index: 1 });
  });

  it('AC-5 applies the grounding hunk rule at the edges of a hunk', () => {
    const at = (s: number, e?: number) => validateCase(caseOf([must('src/a.ts', s, e)]) as never, diff);
    // line 9 is one line before the hunk (10-13)
    expect(at(9).ok).toBe(false);
    // line 10 is the first hunk line
    expect(at(10).ok).toBe(true);
    // line 13 is the last hunk line
    expect(at(13).ok).toBe(true);
    // line 14 is one line after the hunk
    expect(at(14).ok).toBe(false);
    // a range that merely reaches into the hunk intersects it
    expect(at(8, 10).ok).toBe(true);
    // a range that ends just before the hunk does not
    expect(at(5, 9).ok).toBe(false);
  });

  it('AC-5 reports the offending index when the first expectation is fine and a later one is outside', () => {
    const r = validateCase(
      caseOf([must('src/a.ts', 10), must('src/b.ts', 2), must('src/a.ts', 99)]) as never,
      diff,
    );
    // index 2 (line 99) is outside every hunk
    expect(r).toEqual({ ok: false, code: 'expectation_outside_diff', index: 2 });
  });

  it('AC-5 normalises a/ b/ ./ prefixes of expectation paths before looking them up', () => {
    // b/src/a.ts resolves to the diff's src/a.ts
    expect(validateCase(caseOf([must('b/src/a.ts', 11)]) as never, diff).ok).toBe(true);
    // ./src/b.ts resolves to src/b.ts
    expect(validateCase(caseOf([must('./src/b.ts', 2)]) as never, diff).ok).toBe(true);
  });

  it('AC-5 checks must_not_flag expectations the same way as must_find', () => {
    const r = validateCase(caseOf([mustNot('src/a.ts', 500)]) as never, diff);
    // a forbidden range outside the diff is just as invalid
    expect(r).toEqual({ ok: false, code: 'expectation_outside_diff', index: 0 });
  });
});

describe('AC-6 multi-file diffs and size limits', () => {
  it('AC-6 accepts a diff with several files and expectations in each', () => {
    const r = validateCase(caseOf([must('src/a.ts', 11), must('src/b.ts', 2), mustNot('src/b.ts', 3)]) as never, diff);
    // no single-file restriction
    expect(r.ok).toBe(true);
  });

  it('AC-6 allows input_diff of exactly 200 KB and rejects one byte more', () => {
    const limit = 200 * 1024;
    // exactly at the limit is fine
    expect(validateCase(caseOf([], { input_diff: 'x'.repeat(limit) }) as never, diff).ok).toBe(true);
    // one byte over is too large
    expect(validateCase(caseOf([], { input_diff: 'x'.repeat(limit + 1) }) as never, diff)).toMatchObject({
      ok: false,
      code: 'too_large',
    });
  });

  it('AC-6 measures the size limit in UTF-8 bytes, not characters', () => {
    // 102401 two-byte characters = 204802 bytes > 204800
    const r = validateCase(caseOf([], { input_diff: 'é'.repeat(102_401) }) as never, diff);
    expect(r).toMatchObject({ ok: false, code: 'too_large' });
  });

  it('AC-6 limits the total size of input_files to 400 KB', () => {
    const limit = 400 * 1024;
    const files = (n: number) => [
      { path: 'a.txt', content: 'x'.repeat(n) },
      { path: 'b.txt', content: '' },
    ];
    // exactly 400 KB in total is fine
    expect(validateCase(caseOf([], { input_files: files(limit) }) as never, diff).ok).toBe(true);
    // one byte over is too large
    expect(validateCase(caseOf([], { input_files: files(limit + 1) }) as never, diff)).toMatchObject({
      ok: false,
      code: 'too_large',
    });
  });

  it('AC-6 allows 100 expectations and rejects 101', () => {
    const many = (n: number) => Array.from({ length: n }, () => must('src/a.ts', 10));
    // 100 is the maximum
    expect(validateCase(caseOf(many(100)) as never, diff).ok).toBe(true);
    // 101 is one too many
    expect(validateCase(caseOf(many(101)) as never, diff)).toMatchObject({ ok: false, code: 'too_large' });
  });

  it('AC-6 limits the case name to 120 characters in the contract', () => {
    const base = { input_diff: DIFF_TEXT, expected_output: [] };
    // 120 characters pass
    expect(EvalCaseInput.safeParse({ ...base, name: 'n'.repeat(120) }).success).toBe(true);
    // 121 characters fail
    expect(EvalCaseInput.safeParse({ ...base, name: 'n'.repeat(121) }).success).toBe(false);
    // an empty name fails
    expect(EvalCaseInput.safeParse({ ...base, name: '' }).success).toBe(false);
  });
});

describe('AC-47 contradictory expectations', () => {
  it('AC-47 rejects overlapping must_find and must_not_flag on the same file with both indices', () => {
    const r = validateCase(caseOf([must('src/a.ts', 10, 12), mustNot('src/a.ts', 12, 13)]) as never, diff);
    // inclusive ranges share line 12
    expect(r).toEqual({ ok: false, code: 'contradictory_expectations', indices: [0, 1] });
  });

  it('AC-47 reports both indices regardless of which kind comes first', () => {
    const r = validateCase(caseOf([mustNot('src/a.ts', 10, 12), must('src/a.ts', 11)]) as never, diff);
    // the same two expectations, in the other order
    expect(r).toMatchObject({ ok: false, code: 'contradictory_expectations' });
    // indices name expectation 0 and expectation 1 (order within the pair is free)
    expect(!r.ok && [...(r.indices ?? [])].sort()).toEqual([0, 1]);
  });

  it('AC-47 compares paths after a/ b/ ./ normalisation', () => {
    const r = validateCase(caseOf([must('src/a.ts', 11), mustNot('b/src/a.ts', 11)]) as never, diff);
    // b/src/a.ts and src/a.ts are the same file
    expect(r).toMatchObject({ ok: false, code: 'contradictory_expectations' });
  });

  it('AC-47 accepts ranges that touch but do not share a line, other files, and same-kind overlaps', () => {
    // 10-11 and 12-13 share no line
    expect(validateCase(caseOf([must('src/a.ts', 10, 11), mustNot('src/a.ts', 12, 13)]) as never, diff).ok).toBe(true);
    // different files never contradict
    expect(validateCase(caseOf([must('src/a.ts', 11), mustNot('src/b.ts', 2)]) as never, diff).ok).toBe(true);
    // two must_find expectations may overlap
    expect(validateCase(caseOf([must('src/a.ts', 10, 12), must('src/a.ts', 11, 13)]) as never, diff).ok).toBe(true);
    // two must_not_flag expectations may overlap
    expect(validateCase(caseOf([mustNot('src/a.ts', 10, 12), mustNot('src/a.ts', 11, 13)]) as never, diff).ok).toBe(true);
  });
});
