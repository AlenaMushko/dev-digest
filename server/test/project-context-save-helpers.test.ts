import { describe, it, expect } from 'vitest';
import { hasLoneSurrogate } from '../src/modules/project-context/helpers.js';

describe('hasLoneSurrogate', () => {
  it('flags lone high and low surrogates', () => {
    expect(hasLoneSurrogate('a\ud800b')).toBe(true);
    expect(hasLoneSurrogate('a\udc00b')).toBe(true);
    expect(hasLoneSurrogate('\ud800')).toBe(true);
    expect(hasLoneSurrogate('\udc00')).toBe(true);
    expect(hasLoneSurrogate('\udc00\ud800')).toBe(true);
  });
  it('accepts well-formed text and surrogate pairs', () => {
    expect(hasLoneSurrogate('plain')).toBe(false);
    expect(hasLoneSurrogate('ok \u{1F600} ok')).toBe(false);
    expect(hasLoneSurrogate('')).toBe(false);
  });
});
