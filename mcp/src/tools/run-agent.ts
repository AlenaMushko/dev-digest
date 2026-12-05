import { z } from 'zod';
import { ApiAbortedError } from '../api/errors.js';
import { ASK_BEFORE_RERUN, fail, ToolError, type ToolResult } from '../core/errors.js';
import { launchOrJoin, type Launch } from '../core/launch.js';
import { resolveAgent, resolvePull, resolveRepoRef } from '../core/resolvers.js';
import { doneResult, stillRunningResult, terminalResult, type RunExtras } from '../core/run-results.js';
import { DetailArg, FindingsFilterArgs, PrArg, RepoArgs, RunOutput } from '../core/schemas.js';
import { waitForRun } from '../core/wait.js';
import { guarded, tool, type ToolContext } from './types.js';

const CANCEL_TIMEOUT_MS = 5_000;

/** The client aborted (cancel, or its own timeout — indistinguishable). Cancel only a run WE created. */
async function abortedResult(ctx: ToolContext, launch: Launch | undefined, othersWaiting: number): Promise<ToolResult> {
  const ours = launch?.origin === 'created' && !launch.recovered && othersWaiting === 0;
  let note = 'nothing was started';
  if (launch && ours) {
    try {
      await ctx.api.cancelRun(launch.runId, { timeoutMs: CANCEL_TIMEOUT_MS });
      note = `run ${launch.runId} was asked to cancel (cooperative: tokens may already be spent)`;
    } catch {
      note = `run ${launch.runId} could not be cancelled and may still be running`;
    }
  } else if (launch) {
    note = `run ${launch.runId} was not started by this call, so it keeps running`;
  }
  return fail(
    new ToolError({
      code: 'cancelled_by_client',
      message: `The call was cancelled; ${note}.`,
      next: launch
        ? `call get_findings(repo, pr, run_id=${launch.runId}) to see where it stands; ${ASK_BEFORE_RERUN}`
        : 'nothing to do',
    }),
  );
}

export const runAgentOnPr = tool({
  name: 'run_agent_on_pr',
  title: 'Run a reviewer agent on a PR',
  description:
    'Run a reviewer agent on a pull request and wait for its findings. Spends LLM tokens; joins the same agent\'s run if one is already active; may sync PRs from GitHub.',
  inputSchema: {
    ...RepoArgs,
    pr: PrArg,
    agent: z.string().describe('Agent id or name (see list_agents)'),
    max_wait_seconds: z.number().int().min(10).max(900).optional().describe('How long to wait, 10..900 (default 45, below common client timeouts); on expiry the run keeps going and get_findings reads it'),
    ...FindingsFilterArgs,
    limit: z.number().int().min(1).max(100).optional().describe('Max findings returned, 1..100 (default 20)'),
    detail: DetailArg,
  },
  outputSchema: RunOutput,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  handler: (args, ctx) =>
    guarded(async () => {
      const { api, clock, config, signal } = ctx;
      let launch: Launch | undefined;
      let detached = false;
      const detach = () => {
        if (!launch || detached) return 0;
        detached = true;
        return ctx.launches.detach(launch.runId);
      };
      try {
        const call = signal ? { signal } : undefined;
        const repo = await resolveRepoRef(api, args, call);
        const pull = await resolvePull(api, repo, args.pr, call);
        const agent = await resolveAgent(api, args.agent, call);
        if (!agent.enabled) {
          throw new ToolError({
            code: 'agent_disabled',
            message: `Agent ${agent.name} is disabled.`,
            next: 'enable it in DevDigest → Agents, or pick another one from list_agents',
          });
        }
        const waitSeconds = Math.min(
          Math.max(args.max_wait_seconds ?? config.wait.defaultSeconds, config.wait.minSeconds),
          config.wait.maxSeconds,
        );

        const deadlineAt = clock.now() + waitSeconds * 1000;
        launch = await launchOrJoin({ api, clock, guard: ctx.launches, pull, agent, deadlineAt });
        ctx.launches.attach(launch.runId);
        if (signal?.aborted) throw new ApiAbortedError(signal.reason);

        const startedAt = clock.now();
        const outcome = await waitForRun({
          api,
          clock,
          prId: pull.id,
          runId: launch.runId,
          startedAt,
          deadlineAt,
          signal,
          onPoll: (waited) => ctx.progress?.(`waiting for run ${launch?.runId}`, waited),
        });

        const base = { repo: repo.full_name, prNumber: pull.number };
        const extras: RunExtras = { origin: launch.origin, ...(launch.recovered ? { recovered: true } : {}) };
        if (outcome.kind === 'done') {
          return doneResult({
            ...base,
            review: outcome.review,
            pull,
            args: { detail: args.detail, min_severity: args.min_severity, limit: args.limit },
            budgetChars: config.outputBudgetChars,
            extras: { ...extras, duration_ms: outcome.run.duration_ms, cost_usd: outcome.run.cost_usd },
          });
        }
        if (outcome.kind === 'still_running') {
          return stillRunningResult({
            ...base,
            runId: launch.runId,
            pollAfterSeconds: config.pollAfterSeconds,
            extras: { ...extras, waited_seconds: Math.round(outcome.waitedMs / 1000) },
          });
        }
        return terminalResult({ ...base, status: outcome.kind, run: outcome.run, isError: true, extras });
      } catch (e) {
        if (e instanceof ApiAbortedError) return abortedResult(ctx, launch, detach());
        throw e;
      } finally {
        detach();
      }
    }),
});
