import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr, createWorkspace } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * Historical integrity of multi-agent runs on real Postgres: guarded deletes,
 * cascades that are NOT blocked by the guards, and FK SET NULL.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

type Db = PgFixture['handle']['db'];

/** One agent run with an optional parent, a review with one finding, and a trace. */
async function seedRunWithReview(
  db: Db,
  o: { workspaceId: string; prId: string; multiAgentRunId?: string | null },
) {
  const [run] = await db
    .insert(t.agentRuns)
    .values({
      workspaceId: o.workspaceId,
      prId: o.prId,
      multiAgentRunId: o.multiAgentRunId ?? null,
      provider: 'openai',
      model: 'gpt-4.1',
      status: 'done',
      source: 'local',
    })
    .returning();
  const [review] = await db
    .insert(t.reviews)
    .values({ workspaceId: o.workspaceId, prId: o.prId, runId: run!.id, kind: 'review', verdict: 'comment', summary: 's', score: 90 })
    .returning();
  const [finding] = await db
    .insert(t.findings)
    .values({ reviewId: review!.id, file: 'a.ts', startLine: 1, endLine: 1, severity: 'WARNING', category: 'bug', title: 'T', rationale: 'R', confidence: 0.9 })
    .returning();
  await db.insert(t.runTraces).values({ runId: run!.id, trace: { config: { agent: 'X' } } });
  return { run: run!, review: review!, finding: finding! };
}

async function seedMultiRow(db: Db, workspaceId: string, prId: string, status: 'running' | 'done' = 'done') {
  const [m] = await db
    .insert(t.multiAgentRuns)
    .values({ workspaceId, prId, status, completedAt: status === 'done' ? new Date() : null, agentCount: 1, concurrencyLimit: 3 })
    .returning();
  return m!;
}

d('multi-agent historical integrity (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    pg = await startPg();
    const s = await seed(pg.handle.db);
    workspaceId = s.workspaceId;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient(),
        auth: new MockAuthProvider({ id: s.userId, email: 'you@local', name: 'You' }, { id: workspaceId, name: 'default' }),
      },
    });
  });
  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  const exists = async (table: typeof t.agentRuns | typeof t.reviews | typeof t.findings | typeof t.runTraces | typeof t.multiAgentRuns, col: unknown, id: string) =>
    (await pg.handle.db.select().from(table as typeof t.agentRuns).where(eq(col as typeof t.agentRuns.id, id))).length > 0;

  it('AC-83 deleting a linked run gets 409 run_in_multi_agent_run and deletes nothing', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const multi = await seedMultiRow(pg.handle.db, workspaceId, pr.id);
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    const res = await app.inject({ method: 'DELETE', url: `/runs/${s.run.id}` });
    // refused with the documented code
    expect([res.statusCode, res.json().error?.code]).toEqual([409, 'run_in_multi_agent_run']);
    // the run, its review, its finding and its trace are all still there
    expect(await exists(t.agentRuns, t.agentRuns.id, s.run.id)).toBe(true);
    expect(await exists(t.reviews, t.reviews.id, s.review.id)).toBe(true);
    expect(await exists(t.findings, t.findings.id, s.finding.id)).toBe(true);
    expect(await exists(t.runTraces, t.runTraces.runId, s.run.id)).toBe(true);
  });

  it('AC-84 deleting a standalone run still deletes the run, its reviews, findings and trace', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id });
    const res = await app.inject({ method: 'DELETE', url: `/runs/${s.run.id}` });
    // unchanged behaviour: 200 {ok: true}
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);
    // everything that belonged to the run is gone
    expect(await exists(t.agentRuns, t.agentRuns.id, s.run.id)).toBe(false);
    expect(await exists(t.reviews, t.reviews.id, s.review.id)).toBe(false);
    expect(await exists(t.findings, t.findings.id, s.finding.id)).toBe(false);
    expect(await exists(t.runTraces, t.runTraces.runId, s.run.id)).toBe(false);
  });

  it('AC-109 deleting a review of a linked run gets 409 review_in_multi_agent_run and keeps the review and findings', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const multi = await seedMultiRow(pg.handle.db, workspaceId, pr.id);
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    const res = await app.inject({ method: 'DELETE', url: `/reviews/${s.review.id}` });
    // refused with the documented code
    expect([res.statusCode, res.json().error?.code]).toEqual([409, 'review_in_multi_agent_run']);
    // the review and its finding remain
    expect(await exists(t.reviews, t.reviews.id, s.review.id)).toBe(true);
    expect(await exists(t.findings, t.findings.id, s.finding.id)).toBe(true);
  });

  it('AC-131 deleting a review of a standalone run still deletes the review and its findings', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id });
    const res = await app.inject({ method: 'DELETE', url: `/reviews/${s.review.id}` });
    // unchanged behaviour
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true }]);
    // the review and its finding are gone
    expect(await exists(t.reviews, t.reviews.id, s.review.id)).toBe(false);
    expect(await exists(t.findings, t.findings.id, s.finding.id)).toBe(false);
  });

  it('AC-85 deleting a PR removes its multi runs through the cascade, and the surviving agent runs are unlinked', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const multi = await seedMultiRow(pg.handle.db, workspaceId, pr.id, 'running');
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    await pg.handle.db.delete(t.pullRequests).where(eq(t.pullRequests.id, pr.id));
    // the guard rules do not block the cascade: the parent is gone
    expect(await exists(t.multiAgentRuns, t.multiAgentRuns.id, multi.id)).toBe(false);
    // the agent run survives and no longer points at the parent
    const [run] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, s.run.id));
    expect(run).toBeDefined();
    expect(run!.multiAgentRunId).toBeNull();
  });

  it('AC-85 deleting a repo removes the multi runs of its PRs through the cascade', async () => {
    const { repo, pr } = await createPr(pg.handle.db, workspaceId);
    const multi = await seedMultiRow(pg.handle.db, workspaceId, pr.id);
    const s = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    await pg.handle.db.delete(t.repos).where(eq(t.repos.id, repo.id));
    // PR cascade removed the parent
    expect(await exists(t.multiAgentRuns, t.multiAgentRuns.id, multi.id)).toBe(false);
    // the surviving agent run is unlinked
    const [run] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, s.run.id));
    expect(run?.multiAgentRunId ?? null).toBeNull();
  });

  it('AC-85 deleting a workspace removes its multi runs through the cascade', async () => {
    const foreign = await createWorkspace(pg.handle.db);
    const { pr } = await createPr(pg.handle.db, foreign.id);
    const multi = await seedMultiRow(pg.handle.db, foreign.id, pr.id);
    await seedRunWithReview(pg.handle.db, { workspaceId: foreign.id, prId: pr.id, multiAgentRunId: multi.id });
    await pg.handle.db.delete(t.workspaces).where(eq(t.workspaces.id, foreign.id));
    // the parent is gone with the workspace
    expect(await exists(t.multiAgentRuns, t.multiAgentRuns.id, multi.id)).toBe(false);
  });

  it('AC-130 removing a multi_agent_runs row sets multi_agent_run_id to null on every surviving agent run', async () => {
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const multi = await seedMultiRow(pg.handle.db, workspaceId, pr.id);
    const a = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    const b = await seedRunWithReview(pg.handle.db, { workspaceId, prId: pr.id, multiAgentRunId: multi.id });
    await pg.handle.db.delete(t.multiAgentRuns).where(eq(t.multiAgentRuns.id, multi.id));
    const rows = await pg.handle.db.select().from(t.agentRuns).where(inArray(t.agentRuns.id, [a.run.id, b.run.id]));
    // both agent runs still exist ...
    expect(rows).toHaveLength(2);
    // ... and are unlinked
    expect(rows.map((r) => r.multiAgentRunId)).toEqual([null, null]);
  });
});
