/**
 * Output budget + pagination for list-like results. Never truncates silently: every cut is
 * reported in `pagination` / `truncation`. Invariants (loop-safety):
 *  - a page returns >= 1 item whenever offset < total (the budget is soft for the FIRST item);
 *  - next_offset strictly increases, so a paging loop terminates within `total` pages.
 */
import type { Pagination, Truncation } from './schemas.js';

export interface Capped<V> {
  value: V;
  capped: boolean;
}

/** Cut a string to `max` chars (with an ellipsis) and say whether it was cut. */
export function capText(s: string, max: number): Capped<string> {
  if (s.length <= max) return { value: s, capped: false };
  return { value: `${s.slice(0, Math.max(0, max - 1))}…`, capped: true };
}

export interface FitInput<T, P> {
  all: readonly T[];
  offset: number;
  limit: number;
  /** Total response budget (chars of text + structuredContent). */
  budgetChars: number;
  /** Chars already spent on the envelope (everything except the items). */
  reservedChars: number;
  /** Full projection with per-field caps applied. */
  render: (item: T) => Capped<P>;
  /** Smallest projection; used when even the field-capped first item does not fit. */
  minimal: (item: T) => P;
  /** How many times the payload is counted (text mirrors structuredContent → 2). */
  copies?: number;
}

export interface FitOutput<P> {
  items: P[];
  pagination: Pagination;
  truncation: Truncation;
}

export function fitPage<T, P>(input: FitInput<T, P>): FitOutput<P> {
  const { all, offset, limit, budgetChars, reservedChars, render, minimal, copies = 2 } = input;
  const total = all.length;
  const slice = all.slice(offset, offset + limit);
  const cost = (p: P) => JSON.stringify(p).length * copies;

  const items: P[] = [];
  let used = reservedChars;
  let fieldCapped = false;
  let budgetDropped = false;

  for (const [i, item] of slice.entries()) {
    let r = render(item);
    let c = cost(r.value);
    if (used + c > budgetChars) {
      if (i > 0) {
        budgetDropped = true;
        break;
      }
      r = { value: minimal(item), capped: true }; // soft budget for the first item
      c = cost(r.value);
    }
    items.push(r.value);
    used += c;
    fieldCapped ||= r.capped;
  }

  const nextOffset = offset + items.length;
  const hasMore = nextOffset < total;
  const reason = budgetDropped ? 'budget' : fieldCapped ? 'field_cap' : null;
  return {
    items,
    pagination: {
      total,
      returned: items.length,
      offset,
      limit,
      has_more: hasMore,
      next_offset: hasMore ? nextOffset : null,
    },
    truncation: {
      truncated: reason !== null,
      reason,
      omitted_count: slice.length - items.length,
      budget_chars: budgetChars,
    },
  };
}

/** Clamp caller paging args to their documented bounds. */
export function normalizePaging(
  args: { limit?: number | undefined; offset?: number | undefined },
  defaultLimit: number,
  maxLimit: number,
): { limit: number; offset: number } {
  const limit = Math.min(Math.max(Math.trunc(args.limit ?? defaultLimit), 1), maxLimit);
  const offset = Math.max(Math.trunc(args.offset ?? 0), 0);
  return { limit, offset };
}

/** One-line hint appended to list text so the caller knows how to continue. */
export function continuationHint(p: Pagination, t: Truncation): string | null {
  if (!p.has_more || p.next_offset === null) return null;
  const why = t.reason === 'budget' ? 'Output budget reached; ' : '';
  return `${why}${p.total - p.next_offset} more — call again with offset=${p.next_offset} to continue.`;
}
