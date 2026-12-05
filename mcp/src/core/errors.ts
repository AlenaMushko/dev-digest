/**
 * Tool results and error mapping. Every failure carries a `next` step; no `next` ever tells the
 * caller to re-run a paid tool on its own (see AGENTS.md).
 */
import {
  ApiAbortedError,
  ApiContractError,
  ApiHttpError,
  ApiUnreachableError,
} from '../api/errors.js';
import type { ErrorCode } from './schemas.js';

export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface ToolErrorInit {
  code: ErrorCode;
  message: string;
  next: string;
  retryable?: boolean;
}

/** Thrown by resolvers / views; converted to an `isError` result by `toToolError` + `fail`. */
export class ToolError extends Error {
  readonly code: ErrorCode;
  readonly next: string;
  readonly retryable: boolean;
  constructor(init: ToolErrorInit) {
    super(init.message);
    this.name = 'ToolError';
    this.code = init.code;
    this.next = init.next;
    this.retryable = init.retryable ?? false;
  }
}

export const ASK_BEFORE_RERUN = 'ask the user before re-running a review; it spends LLM tokens';

/** Success result: `text` is what the model reads, `data` is the machine-readable twin. */
export function ok(data: Record<string, unknown>, text: string): ToolResult {
  return { content: [{ type: 'text', text }], structuredContent: data };
}

/** Error result with the single advertised error shape. */
export function fail(err: ToolError): ToolResult {
  const error = { code: err.code, message: err.message, retryable: err.retryable, next: err.next };
  return {
    content: [{ type: 'text', text: `${err.message}\nNext: ${err.next}` }],
    structuredContent: { status: 'error', error },
    isError: true,
  };
}

/** Map anything thrown by the API adapter / helpers to a ToolError. */
export function toToolError(e: unknown): ToolError {
  if (e instanceof ToolError) return e;
  if (e instanceof ApiUnreachableError) {
    return new ToolError({
      code: 'api_unreachable',
      message: e.message,
      next: 'start the DevDigest API (./scripts/dev.sh, port 3001) and retry the read-only call; if a review was being started, check get_findings before any re-run',
      retryable: true,
    });
  }
  if (e instanceof ApiHttpError) {
    if (e.status === 429) {
      const wait = e.retryAfterMs === null ? 'a minute' : `${Math.ceil(e.retryAfterMs / 1000)} s`;
      return new ToolError({
        code: 'rate_limited',
        message: 'The DevDigest API rate limit was hit.',
        next: `wait ${wait}, then retry the read-only call`,
        retryable: true,
      });
    }
    return new ToolError({
      code: 'api_error',
      message: `The DevDigest API answered HTTP ${e.status}${e.code ? ` (${e.code})` : ''}: ${e.message}`,
      next: 'check the API logs from ./scripts/dev.sh; a read-only call can be retried after a short wait',
      retryable: e.status >= 500,
    });
  }
  if (e instanceof ApiContractError) {
    return new ToolError({
      code: 'api_contract_mismatch',
      message: e.message,
      next: 'API and mcp/ are out of sync; update mcp/ or check the server version',
    });
  }
  if (e instanceof ApiAbortedError) {
    return new ToolError({
      code: 'cancelled_by_client',
      message: 'The call was cancelled by the client.',
      next: 'nothing to do; call get_findings(repo, pr) to see whether a review is running',
    });
  }
  return new ToolError({
    code: 'internal_error',
    message: e instanceof Error ? e.message : 'unexpected error',
    next: 'this is a bug in the MCP server; details are on its stderr',
  });
}
