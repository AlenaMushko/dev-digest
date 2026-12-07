/**
 * HTTP adapter for the `DevDigestApi` port. Single-shot: it NEVER retries (the wait loop owns
 * retry policy; startReview is a paid write and must not be repeated). Every response is parsed
 * with the minimal schemas from schemas.ts. Node's fetch sends no `Origin`, which the API requires.
 */
import { z } from 'zod';
import type { Config } from '../config.js';
import { ApiAbortedError, ApiContractError, ApiHttpError, ApiUnreachableError } from './errors.js';
import {
  ActiveRunSchema,
  AgentSchema,
  ApiErrorBodySchema,
  BlastRadiusSchema,
  ConventionsPageSchema,
  PullSchema,
  RepoSchema,
  ReviewSchema,
  RunSchema,
  StartReviewSchema,
} from './schemas.js';
import type { CallOptions, DevDigestApi } from './types.js';

export interface HttpApiOptions {
  baseUrl: Config['apiUrl'];
  requestTimeoutMs: Config['requestTimeoutMs'];
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

/** Retry-After: delta-seconds or an HTTP date → ms (null when absent/invalid). */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

const enc = encodeURIComponent;

export function createHttpApi(opts: HttpApiOptions): DevDigestApi {
  const doFetch = opts.fetch ?? fetch;

  async function call<S extends z.ZodTypeAny>(
    method: 'GET' | 'POST',
    path: string,
    schema: S | null,
    callOpts: CallOptions = {},
    body?: unknown,
  ): Promise<z.output<S>> {
    const timeoutMs = Math.max(1, Math.min(callOpts.timeoutMs ?? opts.requestTimeoutMs, opts.requestTimeoutMs));
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = callOpts.signal ? AbortSignal.any([callOpts.signal, timeout]) : timeout;

    const headers: Record<string, string> = { accept: 'application/json' };
    const init: RequestInit = { method, headers, signal, redirect: 'error' }; // never leave the validated loopback origin
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let res: Response;
    try {
      res = await doFetch(`${opts.baseUrl}${path}`, init);
    } catch (e) {
      if (callOpts.signal?.aborted) throw new ApiAbortedError(e);
      const timedOut = timeout.aborted;
      throw new ApiUnreachableError(
        timedOut ? `no response from the API within ${timeoutMs} ms` : `cannot reach the API at ${opts.baseUrl}`,
        timedOut,
        e,
      );
    }

    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      if (callOpts.signal?.aborted) throw new ApiAbortedError(e);
      throw new ApiUnreachableError('connection lost while reading the API response', timeout.aborted, e);
    }

    if (!res.ok) {
      let code: string | null = null;
      let message = `HTTP ${res.status}`;
      try {
        const parsed = ApiErrorBodySchema.safeParse(JSON.parse(text));
        if (parsed.success) {
          code = parsed.data.error.code;
          message = parsed.data.error.message;
        }
      } catch {
        /* non-JSON error body: keep the status-only message */
      }
      throw new ApiHttpError(res.status, code, message, parseRetryAfter(res.headers.get('retry-after')));
    }

    if (schema === null) return undefined;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ApiContractError(method, path, 'body is not JSON');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      throw new ApiContractError(method, path, issues);
    }
    return parsed.data;
  }

  return {
    listAgents: (o) => call('GET', '/agents', z.array(AgentSchema), o),
    listRepos: (o) => call('GET', '/repos', z.array(RepoSchema), o),
    listPulls: (repoId, o) => call('GET', `/repos/${enc(repoId)}/pulls`, z.array(PullSchema), o),
    listRuns: (prId, o) => call('GET', `/pulls/${enc(prId)}/runs`, z.array(RunSchema), o),
    activeRuns: (prId, o) => call('GET', `/pulls/${enc(prId)}/runs/active`, z.array(ActiveRunSchema), o),
    startReview: (prId, agentId, o) => call('POST', `/pulls/${enc(prId)}/review`, StartReviewSchema, o, { agentId }),
    cancelRun: async (runId, o) => {
      await call('POST', `/runs/${enc(runId)}/cancel`, null, o);
    },
    listReviews: (prId, o) => call('GET', `/pulls/${enc(prId)}/reviews`, z.array(ReviewSchema), o),
    getBlastRadius: (repoId, n, o) =>
      call('GET', `/repos/${enc(repoId)}/pulls/${enc(String(n))}/blast-radius`, BlastRadiusSchema, o),
    listConventions: (repoId, o) => call('GET', `/repos/${enc(repoId)}/conventions`, ConventionsPageSchema, o),
  };
}
