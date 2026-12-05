/** Errors raised by the API adapter. Tool handlers map them to results that carry a "Next" step. */

export class ApiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    /** Parsed Retry-After (ms), when the response had one. */
    readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

/**
 * No usable HTTP response: connection refused/reset, DNS, or our own request timeout.
 * For a POST this is AMBIGUOUS — the server may have received the request.
 */
export class ApiUnreachableError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'ApiUnreachableError';
  }
}

/** The caller's AbortSignal fired (user cancelled / MCP timeout). */
export class ApiAbortedError extends Error {
  constructor(override readonly cause?: unknown) {
    super('request aborted by the caller');
    this.name = 'ApiAbortedError';
  }
}

/** A 2xx body did not match the minimal schema in schemas.ts. */
export class ApiContractError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly issues: string,
  ) {
    super(`API response for ${method} ${path} does not match the expected shape: ${issues}`);
    this.name = 'ApiContractError';
  }
}
