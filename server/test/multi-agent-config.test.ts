import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/platform/config.js';

/**
 * Multi-agent concurrency limits come from env (L per run, G per process).
 * Every case passes an explicit env object: nothing depends on process.env.
 */
const env = (extra: Record<string, string> = {}) => ({ NODE_ENV: 'test', ...extra }) as NodeJS.ProcessEnv;

describe('MULTI_AGENT_CONCURRENCY (per-run limit L)', () => {
  it('AC-15 defaults to 4 when unset', () => {
    // no variable → L = 4
    expect(loadConfig(env()).multiAgentConcurrency).toBe(4);
  });

  it('AC-15 uses the configured value "6"', () => {
    // "6" is read as the number 6
    expect(loadConfig(env({ MULTI_AGENT_CONCURRENCY: '6' })).multiAgentConcurrency).toBe(6);
  });

  it('AC-15 AC-121 accepts the boundaries 1 and 8', () => {
    // the smallest allowed value
    expect(loadConfig(env({ MULTI_AGENT_CONCURRENCY: '1' })).multiAgentConcurrency).toBe(1);
    // the largest allowed value
    expect(loadConfig(env({ MULTI_AGENT_CONCURRENCY: '8' })).multiAgentConcurrency).toBe(8);
  });

  it.each(['0', '9', 'x'])('AC-121 boot fails naming MULTI_AGENT_CONCURRENCY for %j', (bad) => {
    // an out-of-range or non-integer value stops config loading with the variable name in the error
    expect(() => loadConfig(env({ MULTI_AGENT_CONCURRENCY: bad }))).toThrow(/MULTI_AGENT_CONCURRENCY/);
  });
});

describe('MULTI_AGENT_GLOBAL_CONCURRENCY (process limit G)', () => {
  it('AC-79 defaults to 8 when unset', () => {
    // no variable → G = 8
    expect(loadConfig(env()).multiAgentGlobalConcurrency).toBe(8);
  });

  it('AC-79 uses the configured value "16"', () => {
    // "16" is read as the number 16
    expect(loadConfig(env({ MULTI_AGENT_GLOBAL_CONCURRENCY: '16' })).multiAgentGlobalConcurrency).toBe(16);
  });

  it('AC-79 AC-122 accepts the boundaries 1 and 32', () => {
    // the smallest allowed value
    expect(loadConfig(env({ MULTI_AGENT_GLOBAL_CONCURRENCY: '1' })).multiAgentGlobalConcurrency).toBe(1);
    // the largest allowed value
    expect(loadConfig(env({ MULTI_AGENT_GLOBAL_CONCURRENCY: '32' })).multiAgentGlobalConcurrency).toBe(32);
  });

  it.each(['0', '33', 'x'])('AC-122 boot fails naming MULTI_AGENT_GLOBAL_CONCURRENCY for %j', (bad) => {
    // an out-of-range or non-integer value stops config loading with the variable name in the error
    expect(() => loadConfig(env({ MULTI_AGENT_GLOBAL_CONCURRENCY: bad }))).toThrow(/MULTI_AGENT_GLOBAL_CONCURRENCY/);
  });

  it('AC-79 the two limits are independent', () => {
    const cfg = loadConfig(env({ MULTI_AGENT_CONCURRENCY: '2', MULTI_AGENT_GLOBAL_CONCURRENCY: '3' }));
    // L does not leak into G
    expect(cfg.multiAgentConcurrency).toBe(2);
    // G does not leak into L
    expect(cfg.multiAgentGlobalConcurrency).toBe(3);
  });
});
