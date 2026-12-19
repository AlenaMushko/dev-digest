import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import type { MultiAgentRunStatus } from '@devdigest/shared';
import { UniqueLaunchConflict, type MultiAgentRunStore, type StoredMultiRun } from './ports.js';

const PG_UNIQUE_VIOLATION = '23505';

/** Drizzle wraps the postgres-js error as `cause`, so walk the chain. */
function isUniqueViolation(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 5; depth++) {
    if ((cur as { code?: unknown }).code === PG_UNIQUE_VIOLATION) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

type Row = typeof t.multiAgentRuns.$inferSelect;

function toStored(r: Row): StoredMultiRun {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    prId: r.prId,
    status: r.status,
    agentCount: r.agentCount,
    concurrencyLimit: r.concurrencyLimit,
    idempotencyKey: r.idempotencyKey,
    requestHash: r.requestHash,
    createdAt: r.ranAt,
    completedAt: r.completedAt,
    recoveredAt: r.recoveredAt,
  };
}

/**
 * Drizzle-backed MultiAgentRunStore. Owns `multi_agent_runs` and inserts the
 * child `agent_runs` rows in the SAME transaction (D2), so a launch is all or
 * nothing. Every lookup is workspace-scoped except the process-wide boot scan.
 */
export class MultiAgentRepository implements MultiAgentRunStore {
  constructor(private db: Db) {}

  async findByIdempotencyKey(workspaceId: string, key: string): Promise<StoredMultiRun | null> {
    const [row] = await this.db
      .select()
      .from(t.multiAgentRuns)
      .where(and(eq(t.multiAgentRuns.workspaceId, workspaceId), eq(t.multiAgentRuns.idempotencyKey, key)));
    return row ? toStored(row) : null;
  }

  async findRunningForPull(workspaceId: string, prId: string): Promise<StoredMultiRun | null> {
    const [row] = await this.db
      .select()
      .from(t.multiAgentRuns)
      .where(
        and(
          eq(t.multiAgentRuns.workspaceId, workspaceId),
          eq(t.multiAgentRuns.prId, prId),
          eq(t.multiAgentRuns.status, 'running'),
        ),
      );
    return row ? toStored(row) : null;
  }

  async createWithChildren(input: {
    workspaceId: string;
    prId: string;
    agents: { id: string; provider: string; model: string }[];
    concurrencyLimit: number;
    idempotencyKey: string | null;
    requestHash: string;
  }): Promise<{ multiRun: StoredMultiRun; runIds: string[] }> {
    try {
      return await this.db.transaction(async (tx) => {
        const [parent] = await tx
          .insert(t.multiAgentRuns)
          .values({
            workspaceId: input.workspaceId,
            prId: input.prId,
            status: 'running',
            agentCount: input.agents.length,
            concurrencyLimit: input.concurrencyLimit,
            idempotencyKey: input.idempotencyKey,
            requestHash: input.requestHash,
          })
          .returning();
        const runIds: string[] = [];
        // Same column shape as ReviewRepository.createAgentRun (kept in step by
        // the AC-2 integration test) plus the link to the parent. `ran_at` uses
        // clock_timestamp() so request order survives as creation order.
        for (const agent of input.agents) {
          const [child] = await tx
            .insert(t.agentRuns)
            .values({
              workspaceId: input.workspaceId,
              agentId: agent.id,
              prId: input.prId,
              provider: agent.provider,
              model: agent.model,
              status: 'running',
              source: 'local',
              multiAgentRunId: parent!.id,
              ranAt: sql`clock_timestamp()`,
            })
            .returning({ id: t.agentRuns.id });
          runIds.push(child!.id);
        }
        return { multiRun: toStored(parent!), runIds };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new UniqueLaunchConflict();
      throw err;
    }
  }

  async getById(workspaceId: string, id: string): Promise<StoredMultiRun | null> {
    const [row] = await this.db
      .select()
      .from(t.multiAgentRuns)
      .where(and(eq(t.multiAgentRuns.workspaceId, workspaceId), eq(t.multiAgentRuns.id, id)));
    return row ? toStored(row) : null;
  }

  async listForPull(workspaceId: string, prId: string): Promise<StoredMultiRun[]> {
    const rows = await this.db
      .select()
      .from(t.multiAgentRuns)
      .where(and(eq(t.multiAgentRuns.workspaceId, workspaceId), eq(t.multiAgentRuns.prId, prId)))
      .orderBy(desc(t.multiAgentRuns.ranAt));
    return rows.map(toStored);
  }

  async listForRepo(workspaceId: string, repoId: string, limit: number) {
    const rows = await this.db
      .select({ run: t.multiAgentRuns, prNumber: t.pullRequests.number, prTitle: t.pullRequests.title })
      .from(t.multiAgentRuns)
      .innerJoin(t.pullRequests, eq(t.pullRequests.id, t.multiAgentRuns.prId))
      .where(
        and(
          eq(t.multiAgentRuns.workspaceId, workspaceId),
          eq(t.pullRequests.workspaceId, workspaceId),
          eq(t.pullRequests.repoId, repoId),
        ),
      )
      .orderBy(desc(t.multiAgentRuns.ranAt))
      .limit(limit);
    return rows.map((r) => ({ run: toStored(r.run), prNumber: r.prNumber, prTitle: r.prTitle }));
  }

  /** Guarded: only a still-running parent changes, so the first terminal write wins. */
  async finalize(id: string, status: MultiAgentRunStatus, completedAt: Date): Promise<boolean> {
    const rows = await this.db
      .update(t.multiAgentRuns)
      .set({ status, completedAt })
      .where(and(eq(t.multiAgentRuns.id, id), eq(t.multiAgentRuns.status, 'running')))
      .returning({ id: t.multiAgentRuns.id });
    return rows.length > 0;
  }

  async listRunning(): Promise<StoredMultiRun[]> {
    const rows = await this.db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.status, 'running'));
    return rows.map(toStored);
  }

  /** Boot recovery: stamps `recovered_at` only; `completed_at` stays null. */
  async markRecovered(id: string, status: MultiAgentRunStatus, recoveredAt: Date): Promise<boolean> {
    const rows = await this.db
      .update(t.multiAgentRuns)
      .set({ status, recoveredAt })
      .where(and(eq(t.multiAgentRuns.id, id), eq(t.multiAgentRuns.status, 'running')))
      .returning({ id: t.multiAgentRuns.id });
    return rows.length > 0;
  }
}
