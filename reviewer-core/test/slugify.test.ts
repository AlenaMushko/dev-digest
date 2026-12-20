import { describe, it, expect } from 'vitest';
import { slugify } from '../src/slugify.js';
import { slugify as slugifyFromIndex } from '../src/index.js';

/** F001 acceptance tests: pure free-text -> slug normaliser. */
describe('slugify', () => {
  it('AC-1 lowercases uppercase letters, including non-ASCII', () => {
    expect(slugify('Hello World')).toBe('hello-world');
    expect(slugify('ÉCOLE')).toBe('école');
  });

  it('AC-2 removes leading and trailing whitespace', () => {
    expect(slugify('  hello  ')).toBe('hello');
  });

  it('AC-3 replaces each run of whitespace, "-" or "_" between characters with one "-"', () => {
    expect(slugify('a  b')).toBe('a-b');
    expect(slugify('a__b')).toBe('a-b');
    expect(slugify('a - _b')).toBe('a-b');
    expect(slugify('a\tb\nc')).toBe('a-b-c');
    expect(slugify('foo-bar')).toBe('foo-bar');
    // EC-2: mixed separator run
    expect(slugify('a -_ b')).toBe('a-b');
  });

  it('AC-4 returns an empty string for empty or whitespace-only input', () => {
    expect(slugify('')).toBe('');
    expect(slugify('   \t\n')).toBe('');
  });

  it('AC-5 drops a leading or trailing "-" produced by edge separators', () => {
    expect(slugify('-foo_')).toBe('foo');
    expect(slugify(' _foo- ')).toBe('foo');
    expect(slugify('-_-')).toBe('');
    // EC-1: only separators
    expect(slugify(' - ')).toBe('');
  });

  it('AC-6 keeps every other character unchanged apart from lowercasing', () => {
    expect(slugify('Fix: Bug!')).toBe('fix:-bug!');
    expect(slugify('Café')).toBe('café');
    // EC-7: "/", ".", emoji and "<" kept as-is
    expect(slugify('A/B.C 🚀<X')).toBe('a/b.c-🚀<x');
  });

  it('AC-7 treats U+00A0 (NBSP) as whitespace', () => {
    expect(slugify('a\u00A0b')).toBe('a-b');
  });

  it('AC-8 is exported from the public entry src/index.ts', () => {
    expect(slugifyFromIndex(' Hello  World ')).toBe('hello-world');
  });

  it('NFR-3 handles 1,000,000 chars of AC-3 separator runs in linear time (under 500 ms)', () => {
    slugify('warm up Call_'); // warm-up, not timed
    const input = 'A b_'.repeat(250_000);
    const start = performance.now();
    const out = slugify(input);
    const elapsed = performance.now() - start;
    expect(typeof out).toBe('string');
    // Bound is loose on purpose: shared CI runners hit ~110 ms for linear work, while a quadratic
    // or backtracking regex would take seconds on this input.
    expect(elapsed).toBeLessThan(500);
  });
});
