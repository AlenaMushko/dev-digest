import { describe, it, expect } from 'vitest';
import {
  classifyLlmError,
  cooldownRemainingSeconds,
  deriveLatestGeneration,
  isLeaseActive,
  isStale,
} from '../src/modules/onboarding/domain/lifecycle.js';
import type { OnboardingRow } from '../src/modules/onboarding/types.js';
import { ConfigError, ExternalServiceError } from '../src/platform/errors.js';
import { TimeoutError } from '../src/platform/resilience.js';

const NOW = new Date('2026-01-01T12:00:00Z');
const ago = (s: number) => new Date(NOW.getTime() - s * 1000);

function row(over: Partial<OnboardingRow> = {}): OnboardingRow {
  return {
    repoId: 'r', json: null, generatedAt: null, tourIndexSha: null, tourHeadSha: null,
    tourModel: null, tourTokensIn: null, tourTokensOut: null, tourCoverage: null,
    status: 'queued', generationId: 'g1', requestedAt: ago(10), startedAt: null, finishedAt: null,
    error: null, attemptModel: null, attemptTokensIn: null, attemptTokensOut: null,
    attemptCoverage: null, dbNow: NOW, ...over,
  };
}

describe('AC-27 lease', () => {
  it('queued boundary 299/301', () => {
    expect(isLeaseActive(row({ requestedAt: ago(299) }))).toBe(true);
    expect(isLeaseActive(row({ requestedAt: ago(301) }))).toBe(false);
  });
  it('running boundary 149/151', () => {
    expect(isLeaseActive(row({ status: 'running', startedAt: ago(149) }))).toBe(true);
    expect(isLeaseActive(row({ status: 'running', startedAt: ago(151) }))).toBe(false);
  });
  it('terminal or empty is not a lease', () => {
    expect(isLeaseActive(row({ status: 'succeeded' }))).toBe(false);
    expect(isLeaseActive(row({ status: null }))).toBe(false);
  });
});

describe('AC-28 cooldown', () => {
  it('ceil of remainder', () => {
    expect(cooldownRemainingSeconds(row({ status: 'succeeded', requestedAt: ago(10.5) }))).toBe(50);
  });
  it('null at 60 s, without generation, interrupted, enqueue_failed, expired lease', () => {
    expect(cooldownRemainingSeconds(row({ status: 'failed', requestedAt: ago(60) }))).toBeNull();
    expect(cooldownRemainingSeconds(row({ generationId: null, status: null, requestedAt: null }))).toBeNull();
    expect(cooldownRemainingSeconds(row({ status: 'failed', error: 'interrupted' }))).toBeNull();
    expect(cooldownRemainingSeconds(row({ status: 'failed', error: 'enqueue_failed' }))).toBeNull();
    expect(cooldownRemainingSeconds(row({ status: 'queued', requestedAt: ago(301) }))).toBeNull();
  });
});

describe('AC-33 derived interrupted', () => {
  it('expired lease reads failed/interrupted, finished_at null', () => {
    const g = deriveLatestGeneration(row({ status: 'running', startedAt: ago(200), requestedAt: ago(210) }));
    expect(g).toMatchObject({ status: 'failed', error: 'interrupted', finished_at: null });
  });
  it('active lease and terminal rows pass through; no row is null', () => {
    expect(deriveLatestGeneration(row())?.status).toBe('queued');
    expect(deriveLatestGeneration(row({ status: 'failed', error: 'llm_error', finishedAt: ago(5) }))).toMatchObject({
      status: 'failed', error: 'llm_error', finished_at: ago(5).toISOString(),
    });
    expect(deriveLatestGeneration(row({ generationId: null, status: null, requestedAt: null }))).toBeNull();
  });
});

describe('isStale', () => {
  const tour = (index_sha: string | null, snapshot: 'consistent' | 'changed') =>
    ({ index_sha, coverage: { snapshot } }) as never;
  it('rules', () => {
    expect(isStale(null, 'a')).toBe(false);
    expect(isStale(tour('a', 'consistent'), 'a')).toBe(false);
    expect(isStale(tour('a', 'consistent'), 'b')).toBe(true);
    expect(isStale(tour(null, 'consistent'), '')).toBe(false);
    expect(isStale(tour('a', 'changed'), 'a')).toBe(true);
  });
});

describe('AC-22 classifyLlmError', () => {
  it('maps', () => {
    expect(classifyLlmError(new ConfigError('x'))).toBe('no_llm_key');
    expect(classifyLlmError(new TimeoutError(5))).toBe('llm_timeout');
    expect(classifyLlmError(new ExternalServiceError('x', { raw: '{}' }))).toBe('llm_schema');
    expect(classifyLlmError(new ExternalServiceError('x', { status: 500 }))).toBe('llm_error');
    expect(classifyLlmError(new Error('boom'))).toBe('llm_error');
  });
});
