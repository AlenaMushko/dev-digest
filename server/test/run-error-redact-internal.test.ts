import { describe, it, expect } from 'vitest';
import { redactRunError } from '../src/modules/_shared/run-error-redact.js';

describe('redactRunError', () => {
  it('masks an sk- key of 20+ characters', () => {
    expect(redactRunError('bad key sk-abcdefghij0123456789')).toBe('bad key [REDACTED]');
  });

  it('masks the value after Authorization: Bearer', () => {
    const out = redactRunError('Authorization: Bearer abc123 rejected');
    expect(out).not.toContain('abc123');
    expect(out).toContain('rejected');
  });

  it('masks a bare bearer token, case-insensitively', () => {
    expect(redactRunError('sent bearer xyz')).toBe('sent bearer [REDACTED]');
  });

  it('masks the X-API-KEY value', () => {
    expect(redactRunError('X-API-KEY: k1')).toBe('X-API-KEY: [REDACTED]');
  });

  it('is idempotent', () => {
    const once = redactRunError('Authorization: Bearer abc123');
    expect(redactRunError(once)).toBe(once);
  });

  it('leaves text without secrets unchanged', () => {
    expect(redactRunError('Provider timeout after 30s')).toBe('Provider timeout after 30s');
  });
});
