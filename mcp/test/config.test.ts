import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseApiUrl } from '../src/config.js';

describe('parseApiUrl', () => {
  it.each([
    ['http://127.0.0.1:3001', 'http://127.0.0.1:3001'],
    ['http://localhost:3001/', 'http://localhost:3001'],
    ['http://[::1]:3001', 'http://[::1]:3001'],
    ['http://localhost', 'http://localhost'],
  ])('accepts loopback %s', (raw, origin) => {
    expect(parseApiUrl(raw)).toBe(origin);
  });

  it.each([
    ['https://127.0.0.1:3001', 'http:'],
    ['http://example.com:3001', 'host'],
    ['http://192.168.1.5:3001', 'host'],
    ['http://0.0.0.0:3001', 'host'],
    ['http://127.0.0.1.evil.com:3001', 'host'],
    ['http://user:pw@127.0.0.1:3001', 'credentials'],
    ['http://127.0.0.1:3001/api', 'origin only'],
    ['http://127.0.0.1:3001/?x=1', 'origin only'],
    ['not a url', 'valid URL'],
    ['ftp://localhost', 'http:'],
  ])('rejects %s', (raw, hint) => {
    expect(() => parseApiUrl(raw)).toThrow(ConfigError);
    expect(() => parseApiUrl(raw)).toThrow(hint);
  });
});

describe('loadConfig', () => {
  it('defaults to the local API and the documented limits', () => {
    const c = loadConfig({});
    expect(c.apiUrl).toBe('http://127.0.0.1:3001');
    expect(c.wait).toEqual({ defaultSeconds: 300, minSeconds: 10, maxSeconds: 900 });
    expect(c.requestTimeoutMs).toBe(15_000);
    expect(c.outputBudgetChars).toEqual({ concise: 8000, full: 24000 });
  });

  it('reads overrides and rejects out-of-range numbers', () => {
    expect(loadConfig({ DEVDIGEST_API_URL: 'http://localhost:4000', DEVDIGEST_MAX_WAIT_SECONDS: '60' }).wait.maxSeconds).toBe(60);
    expect(() => loadConfig({ DEVDIGEST_MAX_WAIT_SECONDS: '5' })).toThrow(ConfigError);
    expect(() => loadConfig({ DEVDIGEST_BUDGET_FULL_CHARS: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ DEVDIGEST_API_URL: 'http://evil.example' })).toThrow(ConfigError);
  });
});
