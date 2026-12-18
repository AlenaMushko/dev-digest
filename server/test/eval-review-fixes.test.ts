import { describe, it, expect } from 'vitest';
import { unparsedCount } from '../src/modules/eval/repository.js';

describe('L-1 unparsed stored entries are counted, not hidden', () => {
  it('counts skipped array elements and treats non-arrays as zero', () => {
    expect(unparsedCount([1, 2, 3], 1)).toBe(2);
    expect(unparsedCount([], 0)).toBe(0);
    expect(unparsedCount(null, 0)).toBe(0);
  });
});
