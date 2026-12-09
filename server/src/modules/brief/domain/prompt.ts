import type { BriefFacts } from '../types.js';

/** Filled in by T8; empty placeholders keep import-time free of behaviour. */
export const BRIEF_SYSTEM_PROMPT = '';
export const BRIEF_CLAIM_RULES: readonly string[] = [];
export const BRIEF_INJECTION_GUARD = '';

export function renderFactsMessage(_facts: BriefFacts): string {
  throw new Error('NOT_IMPLEMENTED');
}
