/**
 * Start (or join) a review run. The paid POST happens at most once per call and is never retried.
 *
 * - In-process single flight per `prId:agentId`: lookup + startReview run once; concurrent callers
 *   share the result and become `joined`. (Does NOT protect across several MCP processes or
 *   against a run started from the UI between lookup and POST; the API has no idempotency key.)
 * - Ambiguous POST failure (timeout / connection lost / 5xx / unreadable 2xx): look for a NEW run of
 *   this agent (not in the pre-POST snapshot). Found → `recovered`, treated as joined (cannot be
 *   proven ours, so never cancelled). Not found → `start_unconfirmed`, retryable:false.
 */
import { ApiAbortedError, ApiContractError, ApiHttpError, ApiUnreachableError } from '../api/errors.js';
import type { Agent, DevDigestApi, Pull } from '../api/types.js';
import type { Clock } from './clock.js';
import { REQUEST_CAP_MS } from './wait.js';
import { ASK_BEFORE_RERUN, ToolError } from './errors.js';

export type Origin = 'created' | 'joined';
export interface Launch {
  runId: string;
  origin: Origin;
  /** The POST outcome was ambiguous and a probable new run was adopted. */
  recovered: boolean;
}

export const RECOVERY_CHECKS = 2;
export const RECOVERY_GAP_MS = 2_000;

/** In-process registry: in-flight launches and how many callers currently wait on each run. */
export class LaunchGuard {
  private readonly inflight = new Map<string, Promise<Launch>>();
  private readonly waiters = new Map<string, number>();

  /** Run `start` once per key; later concurrent callers get the same launch as `joined`. */
  async singleFlight(key: string, start: () => Promise<Launch>): Promise<Launch> {
    const existing = this.inflight.get(key);
    if (existing) return { ...(await existing), origin: 'joined' };
    const p = start();
    this.inflight.set(key, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(key);
    }
  }

  attach(runId: string): void {
    this.waiters.set(runId, (this.waiters.get(runId) ?? 0) + 1);
  }

  /** Returns how many other callers still wait on the run. */
  detach(runId: string): number {
    const n = (this.waiters.get(runId) ?? 1) - 1;
    if (n <= 0) this.waiters.delete(runId);
    else this.waiters.set(runId, n);
    return Math.max(n, 0);
  }
}

/** HTTP 5xx, no response, or a 2xx we cannot read: the server may have created the run. */
export function isAmbiguousStartFailure(e: unknown): boolean {
  return (
    e instanceof ApiUnreachableError ||
    e instanceof ApiContractError ||
    (e instanceof ApiHttpError && e.status >= 500)
  );
}

/** A definite refusal of the POST (4xx): nothing started. Never retryable: it is a paid write. */
function startRefused(e: unknown): ToolError {
  if (e instanceof ApiHttpError && e.status === 429) {
    const wait = e.retryAfterMs === null ? 'a minute' : `${Math.ceil(e.retryAfterMs / 1000)} s`;
    return new ToolError({
      code: 'rate_limited',
      message: 'The DevDigest API rate limit was hit; no review was started.',
      next: `wait ${wait}, then ask the user before starting the review again; it spends LLM tokens`,
    });
  }
  if (e instanceof ApiHttpError) {
    return new ToolError({
      code: 'api_error',
      message: `The DevDigest API refused to start the review (HTTP ${e.status}${e.code ? ` ${e.code}` : ''}): ${e.message}`,
      next: `fix the cause shown above; ${ASK_BEFORE_RERUN}`,
    });
  }
  return new ToolError({
    code: 'internal_error',
    message: e instanceof Error ? e.message : 'unexpected error while starting the review',
    next: `this is a bug in the MCP server; check get_findings(repo, pr) before any re-run, and ${ASK_BEFORE_RERUN}`,
  });
}

const unconfirmed = (why: string) =>
  new ToolError({
    code: 'start_unconfirmed',
    message: `The review request got no clear answer (${why}); a run may or may not have started.`,
    next: `no new run observed for this agent; call get_findings(repo, pr, agent) to check, and ${ASK_BEFORE_RERUN}`,
    retryable: false,
  });

export interface LaunchInput {
  api: DevDigestApi;
  clock: Clock;
  guard: LaunchGuard;
  pull: Pick<Pull, 'id'>;
  agent: Pick<Agent, 'id'>;
  /** Absolute call deadline (clock.now() scale); recovery after an ambiguous POST stays inside it. */
  deadlineAt?: number;
}

/** Join the agent's active run on this PR, or start one. Never throws a retryable error for the POST. */
export function launchOrJoin(input: LaunchInput): Promise<Launch> {
  const { guard, pull, agent } = input;
  return guard.singleFlight(`${pull.id}:${agent.id}`, () => doLaunch(input));
}

async function doLaunch({ api, clock, pull, agent, deadlineAt }: LaunchInput): Promise<Launch> {
  const active = (await api.activeRuns(pull.id)).find((r) => r.agent_id === agent.id);
  if (active) return { runId: active.run_id, origin: 'joined', recovered: false };

  let snapshot: Set<string> | null = null;
  try {
    snapshot = new Set((await api.listRuns(pull.id)).filter((r) => r.agent_id === agent.id).map((r) => r.run_id));
  } catch (e) {
    if (e instanceof ApiAbortedError) throw e;
    snapshot = null; // recovery is impossible without it → start_unconfirmed on an ambiguous POST
  }

  try {
    const started = await api.startReview(pull.id, agent.id); // no signal: the response must not be lost
    const mine = started.runs.find((r) => r.agent_id === agent.id) ?? started.runs[0];
    if (!mine) throw new ApiContractError('POST', `/pulls/${pull.id}/review`, 'no run in the response');
    return { runId: mine.run_id, origin: 'created', recovered: false };
  } catch (e) {
    if (!isAmbiguousStartFailure(e)) throw startRefused(e);
    if (snapshot === null) throw unconfirmed('and the run list before it could not be read');
    return recover(api, clock, pull.id, agent.id, snapshot, deadlineAt ?? Number.POSITIVE_INFINITY);
  }
}

async function recover(
  api: DevDigestApi,
  clock: Clock,
  prId: string,
  agentId: string,
  before: ReadonlySet<string>,
  deadlineAt: number,
): Promise<Launch> {
  for (let i = 0; i < RECOVERY_CHECKS; i++) {
    const remaining = deadlineAt - clock.now(); // the first check always runs; later ones only inside the deadline
    try {
      const timeoutMs = Math.min(REQUEST_CAP_MS, Math.max(1_000, remaining));
      const fresh = (await api.listRuns(prId, { timeoutMs })).find((r) => r.agent_id === agentId && !before.has(r.run_id));
      if (fresh) return { runId: fresh.run_id, origin: 'joined', recovered: true };
    } catch {
      /* try the next check */
    }
    if (i < RECOVERY_CHECKS - 1) {
      const left = deadlineAt - clock.now();
      if (left <= 0) break;
      await clock.sleep(Math.min(RECOVERY_GAP_MS, left));
    }
  }
  throw unconfirmed('no new run appeared for this agent');
}
