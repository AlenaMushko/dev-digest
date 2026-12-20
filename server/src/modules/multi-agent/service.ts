import {
  MultiAgentRunRequest,
  type AgentColumn,
  type AgentRunEstimate,
  type AgentRunEstimates,
  type MultiAgentRun,
  type MultiAgentRunSummary,
  type RepoMultiAgentRunSummary,
} from '@devdigest/shared';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { redactRunError } from '../_shared/run-error-redact.js';
import { ESTIMATE_WINDOW } from './constants.js';
import { groupFindings } from './domain/grouping.js';
import { summarizeHistory } from './domain/estimates.js';
import {
  columnStatus,
  costSummary,
  elapsedMs,
  finalStatus,
  isValidIdempotencyKey,
  requestHash,
} from './domain/lifecycle.js';
import {
  UniqueLaunchConflict,
  type LinkedRunView,
  type AgentRef,
  type MultiAgentDeps,
  type StoredMultiRun,
} from './ports.js';

/** Fixed text stored on runs failed by a crashed background execution (never the raw error). */
const CRASH_MESSAGE = 'Multi-agent run execution failed unexpectedly';

/** Fixed text for a run that ended without recording its own result. */
const NO_RESULT_MESSAGE = 'Run ended without recording a result';

/** Pino-compatible logger; accepted as `unknown` at the ports and narrowed here. */
type Log = { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void };

function asLog(x: unknown): Log | undefined {
  const l = x as Partial<Log> | null | undefined;
  return l && typeof l.info === 'function' && typeof l.error === 'function' ? (l as Log) : undefined;
}

/**
 * Multi-agent run use cases. Owns launch (validation, idempotency, atomic
 * creation, then background execution), lifecycle (finalize, boot recovery),
 * the run view with deterministic grouping, and history-based estimates. It
 * reaches review data only through the `LinkedReviewRuns` port.
 */
export class MultiAgentRunService<TAgent extends AgentRef = AgentRef> {
  constructor(private deps: MultiAgentDeps<TAgent>) {}

  // ---- launch ---------------------------------------------------------------

  async launch(
    workspaceId: string,
    prId: string,
    body: unknown,
    idempotencyKey: string | undefined,
    logger?: unknown,
  ): Promise<MultiAgentRun> {
    const log = asLog(logger) ?? asLog(this.deps.logger);
    const { store, reviews, agents, limits } = this.deps;

    if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
      throw new AppError('invalid_idempotency_key', 'Idempotency-Key must be 1-128 characters of A-Z a-z 0-9 _ -', 400);
    }
    const parsed = MultiAgentRunRequest.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        'invalid_multi_agent_request',
        'agent_ids must be 1-8 distinct agent ids',
        400,
      );
    }
    const agentIds = parsed.data.agent_ids;

    if (!(await reviews.pullSummary(workspaceId, prId))) throw new NotFoundError('Pull request not found');

    const hash = requestHash(prId, agentIds);
    if (idempotencyKey !== undefined) {
      const replay = await this.replay(workspaceId, idempotencyKey, hash);
      if (replay) return replay;
    }

    // Disabled agents are allowed: the user picked them explicitly (AC-98).
    const workspaceAgents = new Map((await agents.list(workspaceId)).map((a) => [a.id, a]));
    const selected: TAgent[] = [];
    for (const id of agentIds) {
      const agent = workspaceAgents.get(id);
      if (!agent) throw new AppError('agent_not_found', 'Agent not found', 404);
      selected.push(agent);
    }

    const running = await store.findRunningForPull(workspaceId, prId);
    if (running) throw this.inProgress(running.id);

    let created: Awaited<ReturnType<typeof store.createWithChildren>>;
    try {
      created = await store.createWithChildren({
        workspaceId,
        prId,
        agents: selected.map((a) => ({ id: a.id, provider: a.provider, model: a.model })),
        concurrencyLimit: limits.perRun,
        idempotencyKey: idempotencyKey ?? null,
        requestHash: hash,
      });
    } catch (err) {
      if (!(err instanceof UniqueLaunchConflict)) throw err;
      // A racing request won an index. Which one Postgres reports is not
      // guaranteed, so re-read: the key's run first, then the running run (D7).
      if (idempotencyKey !== undefined) {
        const replay = await this.replay(workspaceId, idempotencyKey, hash);
        if (replay) return replay;
      }
      const winner = await store.findRunningForPull(workspaceId, prId);
      throw this.inProgress(winner?.id);
    }

    const { multiRun, runIds } = created;
    log?.info(
      {
        multiAgentRunId: multiRun.id,
        prId,
        agentIds,
        agentCount: selected.length,
        concurrencyLimit: limits.perRun,
        globalConcurrencyLimit: limits.global,
      },
      'multi-agent: run started',
    );

    // The creation transaction has committed: only now may anything run (AC-69).
    void this.runInBackground(
      workspaceId,
      prId,
      multiRun.id,
      selected.map((agent, i) => ({ agent, runId: runIds[i]! })),
      log,
    );

    return this.get(workspaceId, multiRun.id);
  }

  /** Existing run for a replayed key: same request → that run, otherwise 422. */
  private async replay(workspaceId: string, key: string, hash: string): Promise<MultiAgentRun | null> {
    const existing = await this.deps.store.findByIdempotencyKey(workspaceId, key);
    if (!existing) return null;
    if (existing.requestHash !== hash) {
      throw new AppError('idempotency_key_reused', 'Idempotency-Key was used for a different request', 422);
    }
    return this.get(workspaceId, existing.id);
  }

  private inProgress(multiAgentRunId: string | undefined): AppError {
    return new AppError(
      'multi_agent_run_in_progress',
      'A multi-agent run is already running for this pull request',
      409,
      multiAgentRunId ? { multi_agent_run_id: multiAgentRunId } : undefined,
    );
  }

  /** Execution outside the request; never throws. A crash fails the open runs, then finalizes. */
  private async runInBackground(
    workspaceId: string,
    prId: string,
    multiAgentRunId: string,
    jobs: { agent: TAgent; runId: string }[],
    log: Log | undefined,
  ): Promise<void> {
    try {
      try {
        await this.deps.reviews.executeLinkedRuns(
          { workspaceId, prId, multiAgentRunId, perRunLimit: this.deps.limits.perRun, jobs },
          log,
        );
        // Every agent has settled; a run still `running` lost its result write.
        await this.deps.reviews.failRunningLinkedRuns(multiAgentRunId, NO_RESULT_MESSAGE);
      } catch {
        // The raw error may carry provider text, so only a fixed message is stored or logged.
        await this.deps.reviews.failRunningLinkedRuns(multiAgentRunId, CRASH_MESSAGE);
      }
      await this.finalizeIn(workspaceId, multiAgentRunId, log);
    } catch (err) {
      log?.error(
        { multiAgentRunId, err: redactRunError((err as Error).message) },
        'multi-agent: finalization failed',
      );
    }
  }

  // ---- lifecycle ------------------------------------------------------------

  /** Finalize a run once all its agent runs are terminal. Idempotent. */
  async finalize(id: string): Promise<void> {
    const row = (await this.deps.store.listRunning()).find((r) => r.id === id);
    if (row) await this.finalizeIn(row.workspaceId, id, asLog(this.deps.logger));
  }

  private async finalizeIn(workspaceId: string, id: string, log: Log | undefined): Promise<void> {
    const { store, reviews, now } = this.deps;
    const row = await store.getById(workspaceId, id);
    if (!row || row.status !== 'running') return;
    const linked = await reviews.linkedRuns(workspaceId, id);
    if (linked.length === 0 || linked.some((r) => r.status === 'running' || r.status == null)) return;
    const status = finalStatus(linked.map((r) => r.status!));
    const completedAt = now();
    if (!(await store.finalize(id, status, completedAt))) return;
    log?.info(
      { multiAgentRunId: id, status, elapsedMs: elapsedMs(row.createdAt, completedAt, null), ...countByStatus(linked), recovered: false },
      `multi-agent: run finalized ${status}`,
    );
  }

  /** Boot: finalize every run left `running` by a dead process. Returns how many. */
  async recoverOnBoot(): Promise<number> {
    const { store, reviews, now } = this.deps;
    const log = asLog(this.deps.logger);
    let recovered = 0;
    for (const row of await store.listRunning()) {
      const linked = await reviews.linkedRuns(row.workspaceId, row.id);
      const status = finalStatus(linked.map((r) => r.status ?? 'failed'));
      if (!(await store.markRecovered(row.id, status, now()))) continue;
      recovered++;
      log?.info(
        { multiAgentRunId: row.id, status, elapsedMs: null, ...countByStatus(linked), recovered: true },
        `multi-agent: run recovered as ${status}`,
      );
    }
    return recovered;
  }

  // ---- reads ----------------------------------------------------------------

  async get(workspaceId: string, id: string): Promise<MultiAgentRun> {
    const { store, reviews, limits } = this.deps;
    const row = await store.getById(workspaceId, id);
    if (!row) throw new NotFoundError('Multi-agent run not found');
    const [linked, pull] = await Promise.all([
      reviews.linkedRuns(workspaceId, id),
      reviews.pullSummary(workspaceId, row.prId),
    ]);

    const columns: AgentColumn[] = linked.map((r) => ({
      run_id: r.run_id,
      agent_id: r.agent_id,
      agent_name: r.agent_name,
      provider: r.provider,
      model: r.model,
      status: columnStatus(r.status, r.started_at),
      // Provider error text can echo a secret: always masked on the way out (AC-105).
      error: r.error == null ? null : redactRunError(r.error),
      verdict: r.verdict,
      score: r.score,
      summary: r.summary,
      duration_ms: r.duration_ms,
      cost_usd: r.cost_usd,
      findings: r.findings,
    }));
    const grouped = groupFindings({
      runs: columns.map((c) => ({
        run_id: c.run_id,
        agent_id: c.agent_id,
        agent_name: c.agent_name,
        status: c.status,
        findings: c.findings,
      })),
    });
    const cost = costSummary(linked);
    return {
      id: row.id,
      pr_id: row.prId,
      pr_number: pull?.number ?? null,
      ran_at: row.createdAt.toISOString(),
      status: row.status,
      completed_at: row.completedAt?.toISOString() ?? null,
      recovered_at: row.recoveredAt?.toISOString() ?? null,
      elapsed_ms: elapsedMs(row.createdAt, row.completedAt, row.recoveredAt),
      agent_count: row.agentCount,
      concurrency_limit: row.concurrencyLimit,
      global_concurrency_limit: limits.global,
      ...cost,
      columns,
      groups: grouped.groups,
      ungrouped_finding_ids: grouped.ungrouped_finding_ids,
    };
  }

  async listForPull(workspaceId: string, prId: string): Promise<MultiAgentRunSummary[]> {
    const { store, reviews } = this.deps;
    if (!(await reviews.pullSummary(workspaceId, prId))) throw new NotFoundError('Pull request not found');
    const rows = await store.listForPull(workspaceId, prId);
    return Promise.all(rows.map((r) => this.summarize(workspaceId, r)));
  }

  /** Newest runs across the PRs of one repo (the results page opens on the latest). */
  async listForRepo(workspaceId: string, repoId: string, limit = 10): Promise<RepoMultiAgentRunSummary[]> {
    const rows = await this.deps.store.listForRepo(workspaceId, repoId, limit);
    return Promise.all(
      rows.map(async ({ run, prNumber, prTitle }) => ({
        ...(await this.summarize(workspaceId, run)),
        pr_id: run.prId,
        pr_number: prNumber,
        pr_title: prTitle,
      })),
    );
  }

  private async summarize(workspaceId: string, r: StoredMultiRun): Promise<MultiAgentRunSummary> {
    const { total_cost_usd, cost_status } = costSummary(await this.deps.reviews.linkedRuns(workspaceId, r.id));
    return {
      id: r.id,
      ran_at: r.createdAt.toISOString(),
      status: r.status,
      agent_count: r.agentCount,
      elapsed_ms: elapsedMs(r.createdAt, r.completedAt, r.recoveredAt),
      total_cost_usd,
      cost_status,
    };
  }

  // ---- estimates ------------------------------------------------------------

  async estimates(workspaceId: string): Promise<AgentRunEstimates> {
    const { agents, reviews, limits } = this.deps;
    const list = await agents.list(workspaceId);
    const estimates: AgentRunEstimate[] = await Promise.all(
      list.map(async (a) => ({
        agent_id: a.id,
        provider: a.provider,
        model: a.model,
        ...summarizeHistory(
          await reviews.runHistory(workspaceId, { id: a.id, provider: a.provider, model: a.model }, ESTIMATE_WINDOW),
        ),
      })),
    );
    return {
      concurrency_limit: limits.perRun,
      global_concurrency_limit: limits.global,
      window: ESTIMATE_WINDOW,
      agents: estimates,
    };
  }
}

/** Counts per stored status, for the one-line lifecycle log (no titles, no text). */
function countByStatus(linked: LinkedRunView[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of linked) counts[r.status ?? 'unknown'] = (counts[r.status ?? 'unknown'] ?? 0) + 1;
  return { agents: linked.length, ...Object.fromEntries(Object.entries(counts).map(([k, v]) => [`${k}Count`, v])) };
}
