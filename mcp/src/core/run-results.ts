/** Result builders shared by run_agent_on_pr and get_findings (one shape per run status). */
import type { Pull, Review, Run } from '../api/types.js';
import { ASK_BEFORE_RERUN, ok, type ToolResult } from './errors.js';
import { renderFindingsText, viewFindings, type ViewArgs } from './findings-view.js';

export interface RunExtras {
  origin?: 'created' | 'joined';
  recovered?: boolean;
  active_run_id?: string;
  duration_ms?: number | null;
  cost_usd?: number | null;
  waited_seconds?: number;
}

const defined = (o: RunExtras): RunExtras =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as RunExtras;

export function doneResult(input: {
  repo: string;
  prNumber: number;
  review: Review;
  pull: Pick<Pull, 'head_sha'>;
  args: ViewArgs;
  budgetChars: { concise: number; full: number };
  extras?: RunExtras;
}): ToolResult {
  const { repo, prNumber, review, pull, args, budgetChars } = input;
  const extras = defined(input.extras ?? {});
  const view = viewFindings(review, pull, args, budgetChars);
  const header = [
    extras.origin ? `Run ${view.run_id} (${extras.origin}${extras.recovered ? ', recovered after an unclear start' : ''}) finished.` : null,
    extras.active_run_id ? `A newer run ${extras.active_run_id} is still running; this is the latest finished review.` : null,
  ].filter(Boolean);
  const text = [...header, `${repo}#${prNumber}`, renderFindingsText(view, args.min_severity)].join('\n');
  return ok({ status: 'done', repo, pr: prNumber, ...view, ...extras }, text);
}

export function stillRunningResult(input: {
  repo: string;
  prNumber: number;
  runId: string;
  pollAfterSeconds: number;
  extras?: RunExtras;
}): ToolResult {
  const { repo, prNumber, runId, pollAfterSeconds } = input;
  const extras = defined(input.extras ?? {});
  const next = `call get_findings(repo, pr, run_id=${runId}) in about ${pollAfterSeconds} s; do not start another run`;
  return ok(
    { status: 'still_running', repo, pr: prNumber, run_id: runId, poll_after_seconds: pollAfterSeconds, ...extras, next },
    `Run ${runId} on ${repo}#${prNumber} is still running${extras.waited_seconds === undefined ? '' : ` after ${extras.waited_seconds} s`}.\nNext: ${next}`,
  );
}

/** failed / cancelled run. `isError` is set by run_agent_on_pr only; get_findings reads it as information. */
export function terminalResult(input: {
  status: 'failed' | 'cancelled';
  repo: string;
  prNumber: number;
  run: Pick<Run, 'run_id' | 'error'>;
  isError: boolean;
  extras?: RunExtras;
}): ToolResult {
  const { status, repo, prNumber, run, isError } = input;
  const extras = defined(input.extras ?? {});
  const next = `${ASK_BEFORE_RERUN}; get_findings(repo, pr, run_id=${run.run_id}) shows this outcome again`;
  const text = `Run ${run.run_id} on ${repo}#${prNumber} ${status}${run.error ? `: ${run.error}` : '.'}\nNext: ${next}`;
  const res = ok({ status, repo, pr: prNumber, run_id: run.run_id, error_message: run.error, ...extras, next }, text);
  return isError ? { ...res, isError: true } : res;
}
