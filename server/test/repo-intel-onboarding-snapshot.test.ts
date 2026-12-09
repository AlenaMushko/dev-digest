import { describe, expect, it } from 'vitest';
import { toIndexCoverage } from '../src/modules/repo-intel/coverage.js';

describe('toIndexCoverage (internal)', () => {
  it('ignores non-finite and non-number counters', () => {
    expect(toIndexCoverage({ bounded: 'x', totalCandidates: NaN, skippedTooLarge: 4 })).toEqual({
      hotnessAvailable: false,
      bounded: null,
      totalCandidates: null,
      skippedTooLarge: 4,
    });
  });
});
