import { describe, expect, it } from 'vitest';
import { redactRunError } from '../src/modules/_shared/run-error-redact.js';

describe('redactRunError Authorization schemes', () => {
  it.each(['Basic dXNlcjpwYXNz', 'Bearer abc.def', 'Token abc123', 'abc123'])('redacts "Authorization: %s"', (value) => {
    const out = redactRunError(`failed: Authorization: ${value} (retry)`);
    expect(out).toContain('Authorization: [REDACTED]');
    expect(out).not.toMatch(/dXNlcjpwYXNz|abc\.def|abc123/);
  });
});
