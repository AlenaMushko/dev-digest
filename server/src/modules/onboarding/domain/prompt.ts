import type { ChatMessage } from '@devdigest/shared';
import type { Candidate, Excerpt, Facts, RunStep, ShedCounts } from '../types.js';

/** Module-local injection guard (D6); the real text lands in T9. */
export const ONBOARDING_INJECTION_GUARD = '';

/**
 * Neutralises `</untrusted` (any case or spacing) and, for paths, `"`, `<`, `>`
 * and line breaks (AC-50). F8: EVERY path string that reaches the prompt (excerpt
 * paths, candidate paths, fact ids) must go through this function. Stub, T9.
 */
export function neutralizeUntrusted(_text: string): string {
  throw new Error('NOT_IMPLEMENTED');
}

/** `<untrusted path="…">` block; `path` is neutralised (F8). Stub, T9. */
export function untrustedBlock(_path: string, _text: string): string {
  throw new Error('NOT_IMPLEMENTED');
}

/** Single request with token budget and shed order (AC-13, AC-63). Stub, T9. */
export function buildOnboardingRequest(_input: {
  systemPrompt: string;
  facts: Facts;
  excerpts: Excerpt[];
  candidates: { critical: Candidate[]; reading: Candidate[] };
  steps: RunStep[];
  schemaJson: string;
  count: (text: string) => number;
}):
  | { ok: true; messages: ChatMessage[]; tokens: number; shed: ShedCounts }
  | { ok: false; shed: ShedCounts } {
  throw new Error('NOT_IMPLEMENTED');
}
