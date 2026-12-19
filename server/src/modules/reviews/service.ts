import type { Container } from '../../platform/container.js';
import type { FindingActionKind, FindingRecord, RunEventKind, RunTrace } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../platform/errors.js';
import type { AgentRow } from '../../db/rows.js';
import { ReviewRepository } from './repository.js';
import { type ReviewDto, type ReviewDtoFinding } from './helpers.js';
import { ReviewRunExecutor, type Logger } from './run-executor.js';
import { actOnFinding as actOnFindingImpl } from './findings.js';
import { reviewToDto, findingRowToDto } from './helpers.js';
import { redactRunError } from '../_shared/run-error-redact.js';

// Re-export DTO types + converters for backward-compatible imports from
// './service.js' (these previously lived here; logic now in ./helpers.ts).
export { findingRowToDto, reviewToDto } from './helpers.js';
export type { ReviewDto, ReviewDtoFinding } from './helpers.js';

/**
 * Review service (the core). Orchestrates:
 *   diff → assemblePrompt(system + repo-map + diff)
 *        → llm.completeStructured({ schema: Review }) (single-pass)
 *        → groundFindings(...) (citation gate — drops findings off the diff)
 *        → persist reviews + kept findings (+ grounding summary)
 *   while streaming RunEvents over container.runBus, and on completion writing
 *   the whole log as ONE RunTrace doc + an agent_runs row.
 *
 * Also: the finding accept/dismiss actions. The bulky run execution lives in
 * run-executor; this class keeps the public method surface.
 */
/** One run of a multi-agent run as the multi-agent module reads it. */
export interface LinkedRunView {
  run_id: string;
  agent_id: string | null;
  agent_name: string | null;
  provider: string | null;
  model: string | null;
  status: string | null;
  started_at: string | null;
  error: string | null;
  verdict: string | null;
  score: number | null;
  summary: string | null;
  duration_ms: number | null;
  cost_usd: number | null;
  findings: FindingRecord[];
}

export class ReviewService {
  private repo: ReviewRepository;
  private agents: Container['agentsRepo'];
  private executor: ReviewRunExecutor;

  constructor(private container: Container) {
    this.repo = new ReviewRepository(container.db);
    this.agents = container.agentsRepo;
    this.executor = new ReviewRunExecutor(container, this.repo, this.agents, this.repo, container.intentService, container.projectContext);
  }

  // ===========================================================================
  // Run a review for one or all enabled agents on a PR.
  // ===========================================================================

  /**
   * Resolve which agents to run. `all` → all enabled agents; else a single agent.
   */
  async resolveTargets(
    workspaceId: string,
    opts: { agentId?: string; all?: boolean },
  ): Promise<AgentRow[]> {
    if (opts.all) return this.agents.listEnabled(workspaceId);
    if (opts.agentId) {
      const agent = await this.agents.getById(workspaceId, opts.agentId);
      if (!agent) throw new NotFoundError('Agent not found');
      return [agent];
    }
    throw new AppError('invalid_run_request', 'Provide agentId or all:true', 400);
  }

  /**
   * Linked (multi-agent) execution: the runs already exist (created with their
   * parent); this loads the PR and runs the agents under the per-run limit and
   * the process-wide slot queue. Resolves when every agent has settled.
   */
  async executeLinkedRuns(
    input: {
      workspaceId: string;
      prId: string;
      multiAgentRunId: string;
      perRunLimit: number;
      jobs: { agent: AgentRow; runId: string }[];
    },
    logger?: Logger,
  ): Promise<void> {
    const pull = await this.repo.getPull(input.workspaceId, input.prId);
    if (!pull) throw new NotFoundError('Pull request not found');
    const repo = await this.repo.getRepo(pull.repoId);
    if (!repo) throw new NotFoundError('Repo not found');
    await this.executor.executeRuns(input.workspaceId, pull, repo, input.jobs, logger, {
      multiAgentRunId: input.multiAgentRunId,
      perRunLimit: input.perRunLimit,
      processSlots: this.container.multiAgentSlots,
    });
  }

  /** Runs of one multi-agent run in creation order, with review + findings. */
  async linkedRuns(workspaceId: string, multiAgentRunId: string): Promise<LinkedRunView[]> {
    const rows = await this.repo.listLinkedRuns(workspaceId, multiAgentRunId);
    return rows.map(({ run, traceAgentName, agentName, review, findings }) => ({
      run_id: run.id,
      agent_id: run.agentId,
      agent_name: traceAgentName ?? agentName,
      provider: run.provider,
      model: run.model,
      status: run.status,
      started_at: run.startedAt ? run.startedAt.toISOString() : null,
      error: run.error,
      verdict: review?.verdict ?? null,
      score: review?.score ?? run.score,
      summary: review?.summary ?? null,
      duration_ms: run.durationMs,
      cost_usd: run.costUsd ?? null,
      findings: findings.map(findingRowToDto),
    }));
  }

  /** Agent, run and multi-agent run of every finding of a multi-agent run (one query). */
  async findingAttribution(workspaceId: string, multiAgentRunId: string) {
    const rows = await this.repo.findingsForMultiRun(workspaceId, multiAgentRunId);
    return rows.map((r) => ({
      finding_id: r.findingId,
      agent_id: r.agentId,
      run_id: r.runId,
      multi_agent_run_id: r.multiAgentRunId,
    }));
  }

  /** Crash path: fail every still-running linked run. Returns how many changed. */
  async failRunningLinkedRuns(multiAgentRunId: string, message: string): Promise<number> {
    return this.repo.failRunningLinkedRuns(multiAgentRunId, redactRunError(message));
  }

  /** Recent finished runs of one agent configuration, newest first. */
  async runHistory(
    workspaceId: string,
    agent: { id: string; provider: string; model: string },
    limit: number,
  ): Promise<{ duration_ms: number | null; cost_usd: number | null }[]> {
    const rows = await this.repo.recentDoneLocalRuns(workspaceId, {
      agentId: agent.id,
      provider: agent.provider,
      model: agent.model,
      limit,
    });
    return rows.map((r) => ({ duration_ms: r.durationMs, cost_usd: r.costUsd }));
  }

  /** Id and number of a pull request in the workspace; null when absent. */
  async pullSummary(workspaceId: string, prId: string): Promise<{ id: string; number: number } | null> {
    const pull = await this.repo.getPull(workspaceId, prId);
    return pull ? { id: pull.id, number: pull.number } : null;
  }

  /** Delete a whole review run (one agent's pass) + its findings (cascade). */
  async deleteReview(workspaceId: string, reviewId: string): Promise<boolean> {
    if ((await this.repo.reviewMultiAgentLink(workspaceId, reviewId)) != null) {
      throw new AppError(
        'review_in_multi_agent_run',
        'This review belongs to a multi-agent run and cannot be deleted on its own',
        409,
      );
    }
    return this.repo.deleteReview(workspaceId, reviewId);
  }

  /** In-flight runs for a PR (server-side source of truth, survives reload). */
  async activeRuns(workspaceId: string, prId: string) {
    return this.repo.activeRunsForPull(workspaceId, prId);
  }

  /** All runs for a PR (any status), newest first — the run history (incl. failures). */
  async listRuns(workspaceId: string, prId: string) {
    return this.repo.listRunsForPull(workspaceId, prId);
  }

  /** Delete one run from the history (+ its trace). */
  async deleteRun(workspaceId: string, runId: string): Promise<boolean> {
    if ((await this.repo.runMultiAgentLink(workspaceId, runId)) != null) {
      throw new AppError(
        'run_in_multi_agent_run',
        'This run belongs to a multi-agent run and cannot be deleted on its own',
        409,
      );
    }
    return this.repo.deleteAgentRun(workspaceId, runId);
  }

  /**
   * Cancel an in-flight run. Signals a live runner to stop at its next
   * checkpoint AND marks the DB row cancelled + completes the bus immediately —
   * so cancel also works for ORPHANED runs (whose background process died on a
   * server restart) where signalling alone would do nothing.
   */
  async cancelRun(runId: string): Promise<void> {
    this.publish(runId, 'info', 'Cancellation requested — stopping…');
    this.container.runBus.cancel(runId);
    const wasRunning = await this.repo.cancelRunIfRunning(runId);
    this.container.runBus.complete(runId);
    // complete() clears the cancel flag. Re-arm it ONLY when the row was really
    // still running, so a LIVE runner stops at its next checkpoint (else it
    // finishes 'done' and overwrites 'cancelled'). For a finished/unknown run a
    // re-armed flag would just leak. The runner's own complete() clears it.
    if (wasRunning) this.container.runBus.cancel(runId);
  }

  /** Reap runs left 'running' by a previous (now-dead) process. Called on boot. */
  async reapStaleRuns(): Promise<number> {
    return this.repo.reapStaleRunningRuns();
  }

  /**
   * Run a review for each target agent. Each agent gets its own runId
   * (= agent_runs.id) created up-front so the SSE route can be subscribed
   * before/while the run progresses. A partial failure in one agent does not
   * abort the others.
   */
  async runReview(
    workspaceId: string,
    prId: string,
    targets: AgentRow[],
    logger?: Logger,
  ): Promise<{ runs: { run_id: string; agent_id: string; agent_name: string }[]; reviews: ReviewDto[] }> {
    const pull = await this.repo.getPull(workspaceId, prId);
    if (!pull) throw new NotFoundError('Pull request not found');
    const repo = await this.repo.getRepo(pull.repoId);
    if (!repo) throw new NotFoundError('Repo not found');

    // Create the agent_run rows up front so a runId is available IMMEDIATELY —
    // the client persists these in global state and subscribes to the SSE
    // stream. The actual (slow) review runs in the background below.
    const runs: { run_id: string; agent_id: string; agent_name: string }[] = [];
    const jobs: { agent: AgentRow; runId: string }[] = [];
    for (const agent of targets) {
      const runId = await this.repo.createAgentRun({
        workspaceId,
        agentId: agent.id,
        prId,
        provider: agent.provider,
        model: agent.model,
      });
      runs.push({ run_id: runId, agent_id: agent.id, agent_name: agent.name });
      jobs.push({ agent, runId });
    }

    // Fire-and-forget: the HTTP response returns now with the runIds; reviews
    // are persisted as each agent finishes and the client refetches on SSE done.
    void this.executor.executeRuns(workspaceId, pull, repo, jobs, logger).catch((err) => {
      logger?.error({ prId, err: (err as Error).message }, 'review: background execution crashed');
    });

    return { runs, reviews: [] };
  }

  private publish(runId: string, kind: RunEventKind, msg: string, data?: unknown) {
    return this.container.runBus.publish(runId, kind, msg, data);
  }

  // ===========================================================================
  // Finding actions
  // ===========================================================================

  async actOnFinding(
    workspaceId: string,
    findingId: string,
    action: FindingActionKind,
  ): Promise<{ finding: ReviewDtoFinding }> {
    return actOnFindingImpl(this.repo, workspaceId, findingId, action);
  }

  // ===========================================================================
  // Reads
  // ===========================================================================

  async reviewsForPull(workspaceId: string, prId: string): Promise<ReviewDto[]> {
    const pull = await this.repo.getPull(workspaceId, prId);
    if (!pull) throw new NotFoundError('Pull request not found');
    const rows = await this.repo.reviewsForPull(prId);
    const names = new Map<string, string>();
    for (const { review } of rows) {
      if (review.agentId && !names.has(review.agentId)) {
        const a = await this.agents.getById(workspaceId, review.agentId);
        if (a) names.set(review.agentId, a.name);
      }
    }
    return rows.map(({ review, findings, run }) =>
      reviewToDto(review, findings, review.agentId ? names.get(review.agentId) : null, run),
    );
  }

  async getRunTrace(runId: string): Promise<RunTrace | undefined> {
    return this.repo.getRunTrace(runId);
  }
}
