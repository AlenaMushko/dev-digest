import { randomUUID } from 'node:crypto';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { OnboardingGenerationStatus } from '@devdigest/shared';
import type { DbExecutor } from '../../db/client.js';
import * as t from '../../db/schema.js';
import { COOLDOWN_SECONDS, QUEUED_LEASE_SECONDS, RUNNING_LEASE_SECONDS } from './constants.js';
import type { OnboardingRepoRecord } from './ports.js';
import type { FinishInput, OnboardingRow } from './types.js';

/**
 * Onboarding data access. Owns `onboarding`; reads `repos`. Every lifecycle
 * write is ONE conditional statement on the DB clock (`now()`): no SELECT before
 * a write, no application clock compared to a DB timestamp (D4, invariant 8).
 * The tour group (`json`, `generated_at`, `tour_*`) is only ever written by
 * `finish`, by the D5 rule.
 */

const ob = t.onboarding;
const seconds = (n: number): SQL => sql`(${n} * interval '1 second')`;

/** AC-27: the generation currently in the row holds a live lease (DB clock). */
const leaseActive = sql`(
  (${ob.status} = 'queued' AND ${ob.requestedAt} > now() - ${seconds(QUEUED_LEASE_SECONDS)})
  OR (${ob.status} = 'running' AND coalesce(${ob.startedAt}, ${ob.requestedAt}) > now() - ${seconds(RUNNING_LEASE_SECONDS)})
)`;

/** AC-26: claimable = no live lease AND (cooldown over OR interrupted/enqueue_failed OR expired lease). */
const claimable = sql`(
  NOT coalesce(${leaseActive}, false)
  AND (
    ${ob.requestedAt} IS NULL
    OR ${ob.requestedAt} <= now() - ${seconds(COOLDOWN_SECONDS)}
    OR ${ob.error} IN ('interrupted', 'enqueue_failed')
    OR ${ob.status} IN ('queued', 'running')
  )
)`;

/** Same as the D5 write rule: new tour values only when `writeTour` holds. */
const tourCase = (writeTour: SQL, next: SQL, current: SQL): SQL =>
  sql`CASE WHEN ${writeTour} THEN ${next} ELSE ${current} END`;

export class OnboardingRepository {
  constructor(private readonly db: DbExecutor) {}

  async getRepo(workspaceId: string, repoId: string): Promise<OnboardingRepoRecord | undefined> {
    const [row] = await this.db
      .select({
        id: t.repos.id,
        workspaceId: t.repos.workspaceId,
        owner: t.repos.owner,
        name: t.repos.name,
        fullName: t.repos.fullName,
        clonePath: t.repos.clonePath,
      })
      .from(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.id, repoId)));
    return row;
  }

  async getRepoForJob(repoId: string): Promise<OnboardingRepoRecord | undefined> {
    const [row] = await this.db
      .select({
        id: t.repos.id,
        workspaceId: t.repos.workspaceId,
        owner: t.repos.owner,
        name: t.repos.name,
        fullName: t.repos.fullName,
        clonePath: t.repos.clonePath,
      })
      .from(t.repos)
      .where(eq(t.repos.id, repoId));
    return row;
  }

  /** The row plus the DB clock read in the same statement. */
  async readRow(repoId: string): Promise<OnboardingRow | undefined> {
    const [row] = await this.db
      .select({
        repoId: ob.repoId,
        json: ob.json,
        generatedAt: ob.generatedAt,
        tourIndexSha: ob.tourIndexSha,
        tourHeadSha: ob.tourHeadSha,
        tourModel: ob.tourModel,
        tourTokensIn: ob.tourTokensIn,
        tourTokensOut: ob.tourTokensOut,
        tourCoverage: ob.tourCoverage,
        status: ob.status,
        generationId: ob.generationId,
        requestedAt: ob.requestedAt,
        startedAt: ob.startedAt,
        finishedAt: ob.finishedAt,
        error: ob.error,
        attemptModel: ob.attemptModel,
        attemptTokensIn: ob.attemptTokensIn,
        attemptTokensOut: ob.attemptTokensOut,
        attemptCoverage: ob.attemptCoverage,
        // decoded like a timestamptz column, so it is a Date like the others
        dbNow: sql<Date>`now()`.mapWith(ob.generatedAt),
      })
      .from(ob)
      .where(eq(ob.repoId, repoId));
    return row as OnboardingRow | undefined;
  }

  /**
   * ONE `INSERT .. ON CONFLICT (repo_id) DO UPDATE .. WHERE` (AC-26). The tour
   * group is never in the SET list. No row returned = not claimed.
   */
  async claim(repoId: string): Promise<{ generationId: string; status: OnboardingGenerationStatus } | null> {
    const generationId = randomUUID();
    const [row] = await this.db
      .insert(ob)
      .values({ repoId, generationId, status: 'queued', requestedAt: sql`now()` })
      .onConflictDoUpdate({
        target: ob.repoId,
        set: {
          generationId,
          status: 'queued',
          requestedAt: sql`now()`,
          startedAt: null,
          finishedAt: null,
          error: null,
          attemptModel: null,
          attemptTokensIn: null,
          attemptTokensOut: null,
          attemptCoverage: null,
        },
        setWhere: claimable,
      })
      .returning({ generationId: ob.generationId });
    return row?.generationId ? { generationId: row.generationId, status: 'queued' } : null;
  }

  /** `queued -> running` (AC-33); `false` when superseded (0 rows). */
  async markRunning(repoId: string, generationId: string): Promise<boolean> {
    const rows = await this.db
      .update(ob)
      .set({ status: 'running', startedAt: sql`now()` })
      .where(and(eq(ob.repoId, repoId), eq(ob.generationId, generationId), eq(ob.status, 'queued')))
      .returning({ repoId: ob.repoId });
    return rows.length > 0;
  }

  /**
   * `running -> succeeded|failed` (AC-32). Attempt group always; the tour
   * group per D5 (AC-25) inside the same statement, `null` leaves it out.
   */
  async finish(repoId: string, generationId: string, input: FinishInput): Promise<boolean> {
    const attempt = {
      status: input.status,
      error: input.error,
      finishedAt: sql`now()`,
      attemptModel: input.model,
      attemptTokensIn: input.tokensIn,
      attemptTokensOut: input.tokensOut,
      attemptCoverage: input.coverage,
    };
    let tour = {};
    if (input.tour) {
      const writeTour = sql`(${input.llmOk}::boolean OR ${ob.json} IS NULL OR ${ob.tourCoverage}->>'llm' = 'failed')`;
      const json = JSON.stringify(input.tour.json);
      const coverage = JSON.stringify(input.coverage);
      tour = {
        json: tourCase(writeTour, sql`${json}::jsonb`, sql`${ob.json}`),
        generatedAt: tourCase(writeTour, sql`now()`, sql`${ob.generatedAt}`),
        tourIndexSha: tourCase(writeTour, sql`${input.tour.indexSha}::text`, sql`${ob.tourIndexSha}`),
        tourHeadSha: tourCase(writeTour, sql`${input.tour.headSha}::text`, sql`${ob.tourHeadSha}`),
        tourModel: tourCase(writeTour, sql`${input.model}::text`, sql`${ob.tourModel}`),
        tourTokensIn: tourCase(writeTour, sql`${input.tokensIn}::integer`, sql`${ob.tourTokensIn}`),
        tourTokensOut: tourCase(writeTour, sql`${input.tokensOut}::integer`, sql`${ob.tourTokensOut}`),
        tourCoverage: tourCase(writeTour, sql`${coverage}::jsonb`, sql`${ob.tourCoverage}`),
      };
    }
    const rows = await this.db
      .update(ob)
      .set({ ...attempt, ...tour })
      .where(and(eq(ob.repoId, repoId), eq(ob.generationId, generationId), eq(ob.status, 'running')))
      .returning({ repoId: ob.repoId });
    return rows.length > 0;
  }

  /** `queued -> failed` after an enqueue failure (AC-57); `false` when superseded. */
  async failQueued(repoId: string, generationId: string, error: 'enqueue_failed'): Promise<boolean> {
    const rows = await this.db
      .update(ob)
      .set({ status: 'failed', error, finishedAt: sql`now()` })
      .where(and(eq(ob.repoId, repoId), eq(ob.generationId, generationId), eq(ob.status, 'queued')))
      .returning({ repoId: ob.repoId });
    return rows.length > 0;
  }

  /** Boot reaper (AC-56): the process that owned every queued/running row is dead at boot, so all of them become `failed`/`interrupted`. */
  async reapInterrupted(): Promise<number> {
    const rows = await this.db
      .update(ob)
      .set({ status: 'failed', error: 'interrupted', finishedAt: sql`now()` })
      .where(sql`${ob.status} IN ('queued', 'running')`)
      .returning({ repoId: ob.repoId });
    return rows.length;
  }
}
