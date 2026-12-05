import { describe, expect, it } from 'vitest';
import { ApiAbortedError, ApiContractError, ApiHttpError, ApiUnreachableError } from '../src/api/errors.js';
import { fail, ok, toToolError, ToolError } from '../src/core/errors.js';
import { ErrorShape, ERROR_CODES } from '../src/core/schemas.js';

const samples: unknown[] = [
  new ApiUnreachableError('down', false),
  new ApiHttpError(429, null, 'slow down', 4200),
  new ApiHttpError(429, null, 'slow down', null),
  new ApiHttpError(500, 'boom', 'boom', null),
  new ApiHttpError(404, 'nf', 'nf', null),
  new ApiContractError('GET', '/x', 'bad'),
  new ApiAbortedError(),
  new Error('weird'),
  'string thrown',
];

describe('toToolError / fail', () => {
  it('maps adapter errors to coded errors with a Next step', () => {
    const codes = samples.map((s) => toToolError(s).code);
    expect(codes).toEqual([
      'api_unreachable',
      'rate_limited',
      'rate_limited',
      'api_error',
      'api_error',
      'api_contract_mismatch',
      'cancelled_by_client',
      'internal_error',
      'internal_error',
    ]);
  });

  it('every error result has Next, the single advertised error shape, and isError', () => {
    for (const s of samples) {
      const r = fail(toToolError(s));
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/\nNext: \S/);
      const sc = r.structuredContent as { status: string; error: unknown };
      expect(sc.status).toBe('error');
      expect(ErrorShape.safeParse(sc.error).success).toBe(true);
    }
  });

  it('no Next tells the caller to re-run a paid tool unconditionally', () => {
    for (const s of samples) {
      expect(toToolError(s).next).not.toMatch(/run_agent_on_pr|re-?run again|run it again/i);
    }
  });

  it('retryable only for read-only retries; 5xx yes, 4xx no, contract no', () => {
    expect(toToolError(new ApiHttpError(503, null, 'x', null)).retryable).toBe(true);
    expect(toToolError(new ApiHttpError(404, null, 'x', null)).retryable).toBe(false);
    expect(toToolError(new ApiContractError('GET', '/x', 'bad')).retryable).toBe(false);
  });

  it('passes a ToolError through unchanged and rounds Retry-After up', () => {
    const e = new ToolError({ code: 'no_review', message: 'm', next: 'n' });
    expect(toToolError(e)).toBe(e);
    expect(toToolError(new ApiHttpError(429, null, 'x', 4200)).next).toContain('5 s');
  });

  it('ok() carries text + structuredContent without isError', () => {
    const r = ok({ a: 1 }, 'hi');
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toEqual({ a: 1 });
  });

  it('ERROR_CODES has no duplicates', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});
