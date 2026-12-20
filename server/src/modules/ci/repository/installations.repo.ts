import { and, desc, eq, inArray, ne, or, isNull } from 'drizzle-orm';
import type { CiInstallation } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';

export type InstallationRow = typeof t.ciInstallations.$inferSelect;
export type InstallationInsert = typeof t.ciInstallations.$inferInsert;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Maps a row (+ its latest CI run) to the API shape (contract keeps explicit nulls). */
export function toInstallation(
  r: InstallationRow,
  lastRun: { status: string | null; at: Date | null } | undefined,
): CiInstallation {
  return {
    id: r.id,
    agent_id: r.agentId,
    repo: r.repo,
    target_type: r.targetType,
    installed_at: r.installedAt.toISOString(),
    status: r.status ?? null,
    base_branch: r.baseBranch ?? null,
    branch: r.branch ?? null,
    pr_number: r.prNumber ?? null,
    pr_url: r.prUrl ?? null,
    last_commit_sha: r.lastCommitSha ?? null,
    post_as: (r.options?.post_as as CiInstallation['post_as']) ?? null,
    triggers: r.options?.triggers ?? null,
    agent_slug: r.agentSlug ?? null,
    agent_version: r.agentVersion ?? null,
    workflow_format_version: r.workflowFormatVersion ?? null,
    exported_fingerprint: r.exportedFingerprint ?? null,
    applied_fingerprint: r.appliedFingerprint ?? null,
    activated_at: iso(r.activatedAt),
    superseded_at: iso(r.supersededAt),
    last_sync_at: iso(r.lastSyncAt),
    last_sync_error_code: r.lastSyncErrorCode ?? null,
    last_sync_error_at: iso(r.lastSyncErrorAt),
    error_code: r.errorCode ?? null,
    last_run_status: (lastRun?.status as CiInstallation['last_run_status']) ?? null,
    last_run_at: iso(lastRun?.at ?? null),
  };
}

/** Owns every Drizzle query on `ci_installations`. */
export class CiInstallationsRepository {
  constructor(readonly db: Db) {}

  async byId(workspaceId: string, id: string): Promise<InstallationRow | null> {
    const [r] = await this.db
      .select()
      .from(t.ciInstallations)
      .where(and(eq(t.ciInstallations.id, id), eq(t.ciInstallations.workspaceId, workspaceId)));
    return r ?? null;
  }

  /** The non-replaced installation of a repository (at most one per workspace, AC-9). */
  async activeForRepo(workspaceId: string, repo: string): Promise<InstallationRow | null> {
    const [r] = await this.db
      .select()
      .from(t.ciInstallations)
      .where(
        and(
          eq(t.ciInstallations.workspaceId, workspaceId),
          eq(t.ciInstallations.repo, repo),
          or(isNull(t.ciInstallations.status), ne(t.ciInstallations.status, 'replaced')),
        ),
      );
    return r ?? null;
  }

  /** Every installation of the repository including replaced ones (attribution candidates). */
  allForRepo(workspaceId: string, repo: string): Promise<InstallationRow[]> {
    return this.db
      .select()
      .from(t.ciInstallations)
      .where(and(eq(t.ciInstallations.workspaceId, workspaceId), eq(t.ciInstallations.repo, repo)));
  }

  /** Non-replaced installations of the workspace (the sync scope). */
  listLive(workspaceId: string): Promise<InstallationRow[]> {
    return this.db
      .select()
      .from(t.ciInstallations)
      .where(
        and(
          eq(t.ciInstallations.workspaceId, workspaceId),
          or(isNull(t.ciInstallations.status), ne(t.ciInstallations.status, 'replaced')),
        ),
      );
  }

  listLiveForAgent(workspaceId: string, agentId: string): Promise<InstallationRow[]> {
    return this.db
      .select()
      .from(t.ciInstallations)
      .where(
        and(
          eq(t.ciInstallations.workspaceId, workspaceId),
          eq(t.ciInstallations.agentId, agentId),
          or(isNull(t.ciInstallations.status), ne(t.ciInstallations.status, 'replaced')),
        ),
      )
      .orderBy(desc(t.ciInstallations.installedAt));
  }

  async insert(values: InstallationInsert): Promise<InstallationRow> {
    const [r] = await this.db.insert(t.ciInstallations).values(values).returning();
    return r!;
  }

  async update(id: string, patch: Partial<InstallationInsert>): Promise<void> {
    await this.db.update(t.ciInstallations).set(patch).where(eq(t.ciInstallations.id, id));
  }

  /** `replaced` is terminal; the row stays as history and as an attribution candidate. */
  markReplaced(id: string, at: Date): Promise<void> {
    return this.update(id, { status: 'replaced', supersededAt: at });
  }

  /** Latest CI run (status + time) per installation, for the overview rows. */
  async lastRuns(ids: string[]): Promise<Map<string, { status: string | null; at: Date | null }>> {
    const out = new Map<string, { status: string | null; at: Date | null }>();
    if (ids.length === 0) return out;
    const rows = await this.db
      .selectDistinctOn([t.ciRuns.ciInstallationId], {
        id: t.ciRuns.ciInstallationId,
        status: t.ciRuns.executionStatus,
        at: t.ciRuns.ranAt,
      })
      .from(t.ciRuns)
      .where(inArray(t.ciRuns.ciInstallationId, ids))
      .orderBy(t.ciRuns.ciInstallationId, desc(t.ciRuns.ranAt), desc(t.ciRuns.id));
    for (const r of rows) if (r.id) out.set(r.id, { status: r.status, at: r.at });
    return out;
  }

  /** Cursor / sync bookkeeping. */
  recordSync(id: string, patch: { syncCursor?: Date | null; lastSyncAt?: Date; lastSyncErrorCode?: string | null; lastSyncErrorAt?: Date | null }): Promise<void> {
    return this.update(id, patch);
  }

  /** Replaces another installation and inserts the new one atomically (the partial unique index allows one live row). */
  installReplacing(replaceId: string | null, values: InstallationInsert): Promise<InstallationRow> {
    return this.db.transaction(async (tx) => {
      if (replaceId) await tx.update(t.ciInstallations).set({ status: 'replaced' }).where(eq(t.ciInstallations.id, replaceId));
      const [r] = await tx.insert(t.ciInstallations).values(values).returning();
      return r!;
    });
  }
}
