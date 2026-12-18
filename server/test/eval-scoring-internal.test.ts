import { describe, it, expect } from 'vitest';
import { aggregateRun, scoreCase } from '../src/modules/eval/domain/scoring.js';

describe('scoreCase edge cases (internal)', () => {
  it('handles empty inputs', () => {
    const s = scoreCase([], []);
    expect([s.tp, s.fp, s.fn, s.pass]).toEqual([0, 0, 0, true]);
    expect(s.pairs).toEqual([]);
  });

  it('pairs 1-to-many: one expectation takes one of many overlapping findings', () => {
    const s = scoreCase(
      [{ expect: 'must_find', file: 'f.ts', start_line: 1, end_line: 9 }],
      [
        { file: 'f.ts', start_line: 1, end_line: 3 },
        { file: 'f.ts', start_line: 2, end_line: 8 },
        { file: 'f.ts', start_line: 9, end_line: 9 },
      ],
    );
    expect(s.pairs).toEqual([{ expectation_index: 0, finding_index: 1 }]);
    expect([s.tp, s.fp]).toEqual([1, 2]);
  });

  it('equal-overlap tie goes to the smaller start, then index', () => {
    const s = scoreCase(
      [{ expect: 'must_find', file: 'f.ts', start_line: 4, end_line: 4 }],
      [
        { file: 'f.ts', start_line: 4, end_line: 4 },
        { file: 'f.ts', start_line: 4, end_line: 4 },
      ],
    );
    expect(s.pairs[0]!.finding_index).toBe(0);
  });

  it('aggregateRun on only-passing cases', () => {
    const s = scoreCase([], []);
    const m = aggregateRun([s, s], [{ kept: 0, dropped: 0 }, { kept: 0, dropped: 0 }]);
    expect([m.cases_passed, m.cases_total]).toEqual([2, 2]);
  });
});
