import { z } from 'zod';
import type { ActiveRun, Run } from '../api/types.js';
import { fail, ToolError } from '../core/errors.js';
import { selectReview } from '../core/findings-view.js';
import { doneResult, stillRunningResult, terminalResult } from '../core/run-results.js';
import { resolveAgent, resolvePull, resolveRepo } from '../core/resolvers.js';
import { DetailArg, FindingsFilterArgs, PaginationArgs, PrArg, RepoArg, RunOutput } from '../core/schemas.js';
import { guarded, tool } from './types.js';

/** Form-based clients (Inspector) send "" or " " for an untouched optional field: treat it as not set. */
const blankToUndefined = (v: string | undefined) => (v === undefined || v.trim() === '' ? undefined : v.trim());

const ms = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);
const newestActive = (runs: ActiveRun[]) => [...runs].sort((a, b) => ms(b.ran_at) - ms(a.ran_at) || (a.run_id < b.run_id ? 1 : -1))[0];

export const getFindings = tool({
  name: 'get_findings',
  title: 'PR review status and findings',
  description:
    'Get the status and findings of a PR review run (the latest, or a specific run_id): still_running, done, failed or cancelled. Does not start a review; may sync the PR list from GitHub.',
  inputSchema: {
    repo: RepoArg,
    pr: PrArg,
    run_id: z.string().optional().describe('A specific run (default: the latest finished review)'),
    agent: z.string().optional().describe('Agent id or name; limits "latest" to this agent'),
    ...FindingsFilterArgs,
    ...PaginationArgs,
    detail: DetailArg,
  },
  outputSchema: RunOutput,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  handler: (args, ctx) =>
    guarded(async () => {
      const call = ctx.signal ? { signal: ctx.signal } : undefined;
      const repo = await resolveRepo(ctx.api, args.repo, call);
      const pull = await resolvePull(ctx.api, repo, args.pr, call);
      const agentArg = blankToUndefined(args.agent);
      const runIdArg = blankToUndefined(args.run_id);
      const agent = agentArg === undefined ? null : await resolveAgent(ctx.api, agentArg, call);
      const budgetChars = ctx.config.outputBudgetChars;
      const view = { detail: args.detail, min_severity: args.min_severity, limit: args.limit, offset: args.offset };
      const reviews = await ctx.api.listReviews(pull.id, call);
      const pollAfterSeconds = ctx.config.pollAfterSeconds;
      const base = { repo: repo.full_name, prNumber: pull.number };

      if (runIdArg !== undefined) {
        const runId = runIdArg;
        const review = selectReview(reviews, { runId, agentId: agent?.id });
        if (review) return doneResult({ ...base, review, pull, args: view, budgetChars });

        const run: Run | undefined = (await ctx.api.listRuns(pull.id, call)).find((r) => r.run_id === runId);
        if (!run) {
          throw new ToolError({
            code: 'run_not_found',
            message: `Run ${runId} does not exist on ${repo.full_name}#${pull.number}.`,
            next: 'call get_findings(repo, pr) without run_id to read the latest review',
          });
        }
        if (agent && run.agent_id !== agent.id) {
          throw new ToolError({
            code: 'run_agent_mismatch',
            message: `Run ${runId} belongs to another agent${run.agent_name ? ` (${run.agent_name})` : ''}.`,
            next: 'drop the agent argument, or pass the agent that owns this run',
          });
        }
        if (run.status === 'failed' || run.status === 'cancelled') {
          return terminalResult({ ...base, status: run.status, run, isError: false });
        }
        if (run.status === 'done') {
          throw new ToolError({
            code: 'review_not_found_for_run',
            message: `Run ${runId} is done, but its review is not visible yet.`,
            next: `call get_findings with run_id=${runId} again shortly`,
            retryable: true,
          });
        }
        return stillRunningResult({ ...base, runId, pollAfterSeconds });
      }

      const review = selectReview(reviews, { agentId: agent?.id });
      const active = newestActive(
        (await ctx.api.activeRuns(pull.id, call)).filter((r) => (agent ? r.agent_id === agent.id : true)),
      );
      if (review) {
        const newer = active && active.run_id !== review.run_id && ms(active.ran_at) >= ms(review.created_at) ? active : undefined;
        return doneResult({
          ...base,
          review,
          pull,
          args: view,
          budgetChars,
          extras: newer ? { active_run_id: newer.run_id } : {},
        });
      }
      if (active) return stillRunningResult({ ...base, runId: active.run_id, pollAfterSeconds });
      return fail(
        new ToolError({
          code: 'no_review',
          message: `No finished review${agent ? ` by ${agent.name}` : ''} for ${repo.full_name}#${pull.number}.`,
          next: 'ask the user whether to start one with run_agent_on_pr; it spends LLM tokens',
        }),
      );
    }),
});
