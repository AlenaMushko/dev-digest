import { describe, expect, it } from 'vitest';
import { capText, continuationHint, fitPage, normalizePaging } from '../src/core/budget.js';

const items = Array.from({ length: 10 }, (_, i) => ({ id: `i${i}`, pad: 'x'.repeat(50) }));
const fit = (o: Partial<Parameters<typeof fitPage<(typeof items)[number], (typeof items)[number]>>[0]> = {}) =>
  fitPage({
    all: items,
    offset: 0,
    limit: 20,
    budgetChars: 100_000,
    reservedChars: 0,
    render: (i) => ({ value: i, capped: false }),
    minimal: (i) => ({ id: i.id, pad: '' }),
    ...o,
  });

describe('capText', () => {
  it('leaves short text, cuts long text and flags it', () => {
    expect(capText('abc', 5)).toEqual({ value: 'abc', capped: false });
    const r = capText('abcdefgh', 5);
    expect(r.value).toHaveLength(5);
    expect(r.capped).toBe(true);
  });
});

describe('fitPage', () => {
  it('returns everything when it fits; no truncation', () => {
    const r = fit();
    expect(r.items).toHaveLength(10);
    expect(r.pagination).toMatchObject({ total: 10, returned: 10, has_more: false, next_offset: null });
    expect(r.truncation).toMatchObject({ truncated: false, reason: null, omitted_count: 0 });
  });

  it('limit cut sets has_more but is NOT truncation', () => {
    const r = fit({ limit: 4 });
    expect(r.pagination).toMatchObject({ returned: 4, has_more: true, next_offset: 4 });
    expect(r.truncation.truncated).toBe(false);
  });

  it('budget drop: reason=budget, next_offset at the first omitted item, omitted_count correct', () => {
    const one = JSON.stringify(items[0]).length * 2;
    const r = fit({ budgetChars: one * 3 + 1 });
    expect(r.items).toHaveLength(3);
    expect(r.truncation).toMatchObject({ truncated: true, reason: 'budget', omitted_count: 7 });
    expect(r.pagination).toMatchObject({ has_more: true, next_offset: 3 });
  });

  it('first item over budget → minimal projection, still returned (soft budget)', () => {
    const r = fit({ budgetChars: 10 });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toEqual({ id: 'i0', pad: '' });
    expect(r.truncation.reason).toBe('budget'); // others dropped for budget
    expect(r.pagination.next_offset).toBe(1);
  });

  it('single oversize item only → reason=field_cap', () => {
    const r = fit({ all: [items[0]!], budgetChars: 10 });
    expect(r.truncation).toMatchObject({ truncated: true, reason: 'field_cap', omitted_count: 0 });
    expect(r.pagination).toMatchObject({ has_more: false, next_offset: null });
  });

  it('render-reported capping surfaces as field_cap', () => {
    const r = fit({ render: (i) => ({ value: i, capped: true }) });
    expect(r.truncation).toMatchObject({ truncated: true, reason: 'field_cap' });
  });

  it('a paging loop with a tiny budget terminates within total pages and visits each id once', () => {
    const seen: string[] = [];
    let offset = 0;
    let pages = 0;
    while (offset !== null && pages < 50) {
      const r = fit({ offset, limit: 3, budgetChars: 1 });
      expect(r.items.length).toBeGreaterThanOrEqual(1);
      seen.push(...r.items.map((i) => i.id));
      expect(r.pagination.next_offset === null || r.pagination.next_offset > offset).toBe(true);
      offset = r.pagination.next_offset as number;
      pages++;
    }
    expect(pages).toBeLessThanOrEqual(items.length);
    expect(seen).toEqual(items.map((i) => i.id));
  });

  it('offset beyond total → empty page, no more, no error', () => {
    const r = fit({ offset: 99 });
    expect(r.items).toEqual([]);
    expect(r.pagination).toMatchObject({ returned: 0, has_more: false, next_offset: null });
  });
});

describe('normalizePaging / continuationHint', () => {
  it('applies defaults and clamps', () => {
    expect(normalizePaging({}, 20, 100)).toEqual({ limit: 20, offset: 0 });
    expect(normalizePaging({ limit: 999, offset: -5 }, 20, 100)).toEqual({ limit: 100, offset: 0 });
    expect(normalizePaging({ limit: 0 }, 20, 100).limit).toBe(1);
  });
  it('hint names next_offset only when more remain', () => {
    const t = { truncated: true, reason: 'budget' as const, omitted_count: 2, budget_chars: 1 };
    expect(continuationHint({ total: 10, returned: 3, offset: 0, limit: 5, has_more: true, next_offset: 3 }, t)).toContain('offset=3');
    expect(continuationHint({ total: 3, returned: 3, offset: 0, limit: 5, has_more: false, next_offset: null }, t)).toBeNull();
  });
});
