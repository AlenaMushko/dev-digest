/**
 * Poll a run to a terminal state under ONE absolute deadline. Read-only (listRuns / listReviews),
 * so it may retry transient failures; it never starts or cancels anything.
 *  - every sleep (poll interval, Retry-After) is clamped to the time left;
 *  - the per-request timeout is min(15 s, time left);
 *  - once the deadline passes, exactly one more status check is made, then `still_running`;
 *  - total wall time <= wait + one request timeout.
 */
import { ApiAbortedError, ApiHttpError, ApiUnreachableError } from '../api/errors.js';
import type { DevDigestApi, Review, Run } from '../api/types.js';
import type { Clock } from './clock.js';
import { ToolError } from './errors.js';
import { selectReview } from './findings-view.js';

export const POLL_FAST_MS = 2_000;
export const POLL_SLOW_MS = 5_000;
export const FAST_PHASE_MS = 10_000;
export const REQUEST_CAP_MS = 15_000;
export const MAX_TRANSIENT_RETRIES = 3;

export type WaitOutcome =
  | { kind: 'done'; run: Run; review: Review }
  | { kind: 'failed' | 'cancelled'; run: Run }
  | { kind: 'still_running'; waitedMs: number };

export interface WaitInput {
  api: DevDigestApi;
  clock: Clock;
  prId: string;
  runId: string;
  /** Absolute time (clock.now() scale) after which we stop waiting. */
  deadlineAt: number;
  startedAt: number;
  signal?: AbortSignal | undefined;
  onPoll?: ((waitedMs: number) => void) | undefined;
}

export async function waitForRun(input: WaitInput): Promise<WaitOutcome> {
  const { api, clock, prId, runId, deadlineAt, startedAt, signal } = input;
  let transient = 0;

  for (;;) {
    const remaining = () => Math.max(0, deadlineAt - clock.now());
    const call = { ...(signal ? { signal } : {}), timeoutMs: Math.min(REQUEST_CAP_MS, Math.max(1_000, remaining())) };
    let sleepMs = clock.now() - startedAt < FAST_PHASE_MS ? POLL_FAST_MS : POLL_SLOW_MS;

    try {
      const run = (await api.listRuns(prId, call)).find((r) => r.run_id === runId);
      if (run?.status === 'failed' || run?.status === 'cancelled') return { kind: run.status, run };
      if (run?.status === 'done') {
        const review = selectReview(await api.listReviews(prId, call), { runId });
        if (!review) {
          throw new ToolError({
            code: 'review_not_found_for_run',
            message: `Run ${runId} is done, but its review is not visible yet.`,
            next: `call get_findings with run_id=${runId} shortly; the run itself finished`,
            retryable: true,
          });
        }
        return { kind: 'done', run, review };
      }
      transient = 0;
    } catch (e) {
      if (e instanceof ApiAbortedError || e instanceof ToolError) throw e;
      if (e instanceof ApiUnreachableError) {
        if (++transient > MAX_TRANSIENT_RETRIES) throw e;
      } else if (e instanceof ApiHttpError && e.status === 429) {
        if (e.retryAfterMs !== null) sleepMs = e.retryAfterMs;
      } else {
        throw e;
      }
    }

    input.onPoll?.(clock.now() - startedAt);
    const left = remaining();
    if (left <= 0) return { kind: 'still_running', waitedMs: clock.now() - startedAt };
    await clock.sleep(Math.min(sleepMs, left), signal);
  }
}
