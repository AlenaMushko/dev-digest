import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import type { CiAttribution, CiExecutionStatus, CiPublishStatus, CiRun, CiVerdict, Verdict } from '@devdigest/shared';
import type { Db, DbTx } from '../../../db/client.js';
import * as t from '../../../db/schema.js';

export const CI_RUNS_PAGE_SIZE = 50;

/** What one ingested workflow-run attempt is stored as (R1). `status` is the CI execution status. */
export interface CiRunRow {
  workspaceId: string;
  agentId: string | null;
  provider: string | null;
  model: string | null;
  ranAt: Date;
  durationMs: number | null;
  findingsCount: number | null;
  blockers: number | null;
  costUsd: number | null;
  error: string | null;
  status: CiExecutionStatus;
  ci: {
    ciInstallationId: string | null;
    repoFullName: string;
    repoGithubId: number;
    workflowRunId: number;
    runAttempt: number;
    prNumber: number | null;
    headSha: string | null;
    baseSha: string | null;
    githubUrl: string | null;
    verdict: CiVerdict | null;
    reviewEvent: Verdict | null;
    reviewEventFallback: boolean | null;
    publishStatus: CiPublishStatus | null;
    publishError: string | null;
    errorCode: string | null;
    artifactSchemaVersion: number | null;
    configFingerprint: string | null;
    attribution: CiAttribution;
    agentName: string | null;
    agentSlug: string | null;
    runCreatedAt: Date;
  };
}

/**
 * Writes the `agent_runs` row (`source='ci'`, `pr_id=null`, status = execution status) and its
 * `ci_runs` row in ONE transaction (AC-73, AC-74, AC-93). Idempotent: a duplicate identity
 * returns `{ created: false }` and writes nothing (AC-71). There is deliberately no update or
 * delete for CI runs (append-only, AC-95).
 */
export async function insertCiRun(
  tx: DbTx,
  row: CiRunRow,
): Promise<{ ciRunId: string; created: boolean }> {
  const [existing] = await tx
    .select({ id: t.ciRuns.id })
    .from(t.ciRuns)
    .where(
      and(
        eq(t.ciRuns.repoGithubId, row.ci.repoGithubId),
        eq(t.ciRuns.workflowRunId, row.ci.workflowRunId),
        eq(t.ciRuns.runAttempt, row.ci.runAttempt),
      ),
    );
  if (existing) return { ciRunId: existing.id, created: false };
  const [run] = await tx
    .insert(t.agentRuns)
    .values({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      prId: null,
      ranAt: row.ranAt,
      provider: row.provider,
      model: row.model,
      durationMs: row.durationMs,
      status: row.status,
      error: row.error,
      source: 'ci',
      findingsCount: row.findingsCount,
      score: null,
      blockers: row.blockers,
      costUsd: row.costUsd,
    })
    .returning({ id: t.agentRuns.id });
  const [ci] = await tx
    .insert(t.ciRuns)
    .values({
      agentRunId: run!.id,
      ciInstallationId: row.ci.ciInstallationId,
      prNumber: row.ci.prNumber,
      ranAt: row.ranAt,
      githubUrl: row.ci.githubUrl,
      repoFullName: row.ci.repoFullName,
      repoGithubId: row.ci.repoGithubId,
      workflowRunId: row.ci.workflowRunId,
      runAttempt: row.ci.runAttempt,
      headSha: row.ci.headSha,
      baseSha: row.ci.baseSha,
      executionStatus: row.status,
      verdict: row.ci.verdict,
      reviewEvent: row.ci.reviewEvent,
      reviewEventFallback: row.ci.reviewEventFallback,
      publishStatus: row.ci.publishStatus,
      publishError: row.ci.publishError,
      errorCode: row.ci.errorCode,
      artifactSchemaVersion: row.ci.artifactSchemaVersion,
      configFingerprint: row.ci.configFingerprint,
      attribution: row.ci.attribution,
      agentName: row.ci.agentName,
      agentSlug: row.ci.agentSlug,
      runCreatedAt: row.ci.runCreatedAt,
    })
    .returning({ id: t.ciRuns.id });
  return { ciRunId: ci!.id, created: true };
}

const REVIEW_EVENT_MAP: Record<string, Verdict> = { approve: 'approve', comment: 'comment', request_changes: 'request_changes' };

function toCiRun(r: { ci: typeof t.ciRuns.$inferSelect; run: typeof t.agentRuns.$inferSelect }): CiRun {
  const { ci, run } = r;
  return {
    id: ci.id,
    ci_installation_id: ci.ciInstallationId ?? null,
    pr_number: ci.prNumber ?? null,
    ran_at: ci.ranAt ? ci.ranAt.toISOString() : null,
    status: run.status ?? null,
    findings_count: run.findingsCount ?? null,
    cost_usd: run.costUsd ?? null,
    github_url: ci.githubUrl ?? null,
    source: 'ci',
    agent: ci.agentName ?? null,
    duration_s: run.durationMs == null ? null : Math.round(run.durationMs / 100) / 10,
    agent_run_id: run.id,
    repo_full_name: ci.repoFullName ?? null,
    workflow_run_id: ci.workflowRunId ?? null,
    run_attempt: ci.runAttempt ?? null,
    head_sha: ci.headSha ?? null,
    base_sha: ci.baseSha ?? null,
    execution_status: ci.executionStatus ?? null,
    verdict: ci.verdict ?? null,
    review_event: ci.reviewEvent ? (REVIEW_EVENT_MAP[ci.reviewEvent] ?? null) : null,
    review_event_fallback: ci.reviewEventFallback ?? null,
    publish_status: ci.publishStatus ?? null,
    publish_error: ci.publishError ?? null,
    error_code: ci.errorCode ?? null,
    attribution: ci.attribution ?? null,
    agent_id: run.agentId ?? null,
    agent_name: ci.agentName ?? null,
    agent_slug: ci.agentSlug ?? null,
    // The attributed agent no longer exists: its FK was nulled but the stored name remains.
    agent_deleted: ci.attribution === 'confirmed' && run.agentId === null,
  };
}

/** Read side of `ci_runs` (joined to the CI `agent_runs` rows). */
export class CiRunsRepository {
  constructor(readonly db: Db) {}

  private base() {
    return this.db
      .select({ ci: t.ciRuns, run: t.agentRuns })
      .from(t.ciRuns)
      .innerJoin(t.agentRuns, eq(t.ciRuns.agentRunId, t.agentRuns.id));
  }

  /** One ingest = one transaction (AC-73); a duplicate identity is a no-op (AC-71). */
  ingest(row: CiRunRow): Promise<{ ciRunId: string; created: boolean }> {
    return this.db.transaction((tx) => insertCiRun(tx, row));
  }

  /** Stored attempt numbers of a workflow run (identity lookup; no GitHub call needed). */
  async storedAttempts(repoGithubId: number, workflowRunId: number): Promise<Set<number>> {
    const rows = await this.db
      .select({ a: t.ciRuns.runAttempt })
      .from(t.ciRuns)
      .where(and(eq(t.ciRuns.repoGithubId, repoGithubId), eq(t.ciRuns.workflowRunId, workflowRunId)));
    return new Set(rows.flatMap((r) => (r.a == null ? [] : [r.a])));
  }

  /** Keyset page, newest first: `before` = `<ran_at ISO>|<id>` of the last row of the previous page (D8). */
  async list(workspaceId: string, before: { ranAt: Date; id: string } | null): Promise<CiRun[]> {
    const cond = and(
      eq(t.agentRuns.workspaceId, workspaceId),
      before
        ? or(
            lt(t.ciRuns.ranAt, before.ranAt),
            and(eq(t.ciRuns.ranAt, before.ranAt), lt(t.ciRuns.id, before.id)),
          )
        : undefined,
    );
    const rows = await this.base()
      .where(cond)
      .orderBy(desc(t.ciRuns.ranAt), desc(t.ciRuns.id))
      .limit(CI_RUNS_PAGE_SIZE);
    return rows.map(toCiRun);
  }

  /** This agent's CI runs: attributed to the agent or to one of its installations. */
  async listForAgent(workspaceId: string, agentId: string, limit = CI_RUNS_PAGE_SIZE): Promise<CiRun[]> {
    const installs = this.db
      .select({ id: t.ciInstallations.id })
      .from(t.ciInstallations)
      .where(eq(t.ciInstallations.agentId, agentId));
    const rows = await this.base()
      .where(
        and(
          eq(t.agentRuns.workspaceId, workspaceId),
          eq(t.ciRuns.attribution, 'confirmed'),
          or(eq(t.agentRuns.agentId, agentId), inArray(t.ciRuns.ciInstallationId, installs)),
        ),
      )
      .orderBy(desc(t.ciRuns.ranAt), desc(t.ciRuns.id))
      .limit(limit);
    return rows.map(toCiRun);
  }
}
