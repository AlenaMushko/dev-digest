import {
  ENTROPY_CLASS,
  ENTROPY_MIN_BITS,
  ENTROPY_MIN_LENGTH,
  ENTROPY_TOKEN_RE,
  REDACTED,
  REDACTION_PATTERNS,
} from '../constants.js';
import type { RedactionCounts } from '../types.js';

/** Shannon entropy in bits per character. */
function bitsPerChar(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Replaces secrets with `[REDACTED]` and counts them per class (AC-59).
 * Patterns run in the fixed order of `REDACTION_PATTERNS`, the entropy class
 * last; all regexes are linear-time (input is attacker-controlled). Output
 * is idempotent: already-redacted text is never counted or replaced again.
 */
export function redactText(text: string): { text: string; counts: RedactionCounts } {
  const counts: RedactionCounts = {};
  const bump = (cls: string): void => {
    counts[cls] = (counts[cls] ?? 0) + 1;
  };
  let out = text;

  for (const { cls, pattern, valueGroup } of REDACTION_PATTERNS) {
    out = out.replace(pattern, (...args: unknown[]) => {
      const match = args[0] as string;
      if (valueGroup === undefined) {
        bump(cls);
        return REDACTED;
      }
      const value = args[valueGroup] as string;
      if (value === REDACTED) return match;
      bump(cls);
      const at = match.indexOf(value);
      return match.slice(0, at) + REDACTED + match.slice(at + value.length);
    });
  }

  out = out.replace(ENTROPY_TOKEN_RE, (token: string) => {
    if (token.length < ENTROPY_MIN_LENGTH || bitsPerChar(token) < ENTROPY_MIN_BITS) return token;
    bump(ENTROPY_CLASS);
    return REDACTED;
  });

  return { text: out, counts };
}

/** Sums per-class counts; inputs are not mutated. */
export function addCounts(a: RedactionCounts, b: RedactionCounts): RedactionCounts {
  const out: RedactionCounts = { ...a };
  for (const [cls, n] of Object.entries(b)) out[cls] = (out[cls] ?? 0) + n;
  return out;
}
