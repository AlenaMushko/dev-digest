import { describe, it, expect } from 'vitest';
import { providerSecretName } from './preflight.js';

/**
 * Pure part of preflight. The route-level preflight ACs that need an agent row
 * (AC-27 secret states, AC-94 secrets list) run in `ci-export.it.test.ts`, because a
 * DB-backed test must use the `.it.test.ts` suffix (server/AGENTS.md).
 */
describe('providerSecretName (AC-94)', () => {
  it('AC-94: openrouter maps to OPENROUTER_API_KEY', () => {
    expect(providerSecretName('openrouter')).toBe('OPENROUTER_API_KEY');
  });

  it('AC-94: openai maps to OPENAI_API_KEY', () => {
    expect(providerSecretName('openai')).toBe('OPENAI_API_KEY');
  });

  it('AC-94: anthropic and unknown providers have no secret (never ANTHROPIC_API_KEY)', () => {
    for (const p of ['anthropic', 'gemini', '', 'OPENAI']) expect(providerSecretName(p)).toBeNull();
  });
});
