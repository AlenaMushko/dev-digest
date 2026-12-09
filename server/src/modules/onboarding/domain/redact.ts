import type { RedactionCounts } from '../types.js';

/** Replaces secrets with `[REDACTED]` and counts them per class (AC-59). Stub, implemented in T5. */
export function redactText(_text: string): { text: string; counts: RedactionCounts } {
  throw new Error('NOT_IMPLEMENTED');
}

export function addCounts(_a: RedactionCounts, _b: RedactionCounts): RedactionCounts {
  throw new Error('NOT_IMPLEMENTED');
}
