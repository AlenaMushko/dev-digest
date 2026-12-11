import { describe, it, expect } from 'vitest';
import { redactText } from '../src/modules/onboarding/domain/redact.js';

describe('redactText internals', () => {
  it('keeps the assignment key and re-redaction is a no-op', () => {
    const once = redactText('token = abcdefgh12345');
    expect(once.text).toBe('token = [REDACTED]');
    expect(redactText(once.text).counts).toEqual({});
  });

  it('does not backtrack catastrophically on repeated delimiters', () => {
    const inputs = ['://'.repeat(10000), 'eyJ.'.repeat(8000), 'password'.repeat(4000), ' '.repeat(32768)];
    for (const input of inputs) {
      const t0 = Date.now();
      redactText(input);
      expect(Date.now() - t0).toBeLessThan(200);
    }
  });
});
