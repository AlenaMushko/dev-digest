import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import { ReviewRepository } from '../src/modules/reviews/repository.js';
import { createMultiAgentRunService } from '../src/modules/multi-agent/wiring.js';
import * as t from '../src/db/schema.js';

/**
 * Multi-agent lifecycle on real Postgres: boot recovery, idempotent
 * finalization and first-terminal-wins completion writes.
 * Only the Date is frozen (fake timers with toFake: ['Date']); nothing sleeps.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

type Db = PgFixture['handle']['db'];

async function seedRun(
  db: Db,
  o: {
    workspaceId: string;
    prId: string;
    status: 'running' | 'done' | 'partial' | 'failed';
    ranAt?: Date;
    completedAt?: Date | null;
    recoveredAt?: Date | null;
    runs: { status: string; costUsd?: number | null }[];
  },
) {
  const [multi] = await db
    .insert(t.multiAgentRuns)
    .values({
      workspaceId: o.workspaceId,
      prId: o.prId,
      status: o.status,
      ranAt: o.ranAt,
      completedAt: o.completedAt ?? null,
      recoveredAt: o.recoveredAt ?? null,
      agentCount: o.runs.length,
      concurrencyLimit: 3,
    })
    .returning();
  const runs = await db
    .insert(t.agentRuns)
    .values(
      o.runs.map((r) => ({
        workspaceId: o.workspaceId,
        prId: o.prId,
        multiAgentRunId: multi!.id,
        provider: 'openai',
        model: 'gpt-4.1',
        status: r.status,
        costUsd: r.costUsd ?? null,
        startedAt: r.status === 'running' ? null : new Date('2026-12-18T09:00:00Z'),
        source: 'local' as const,
      })),
    )
    .returning();
  return { multi: multi!, runs };
}

d('multi-agent lifecycle (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let userId: string;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId, userId } = await seed(pg.handle.db));
  });
  afterAll(async () => {
    await pg?.stop();
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const a of apps) await a.close();
    apps.length = 0;
  });

  async function boot() {
    const app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient(),
        auth: new MockAuthProvider({ id: userId, email: 'you@local', name: 'You' }, { id: workspaceId, name: 'default' }),
      },
    });
    apps.push(app);
    return app;
  }
  const multiRow = async (id: string) => (await pg.handle.db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.id, id)))[0]!;
  const runRow = async (id: string) => (await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, id)))[0]!;

  it('AC-18 AC-127 boot recovery finalizes every running run after the stale-run reaper and stamps recovered_at, not completed_at', async () => {
    const { pr: pr1 } = await createPr(pg.handle.db, workspaceId);
    const { pr: pr2 } = await createPr(pg.handle.db, workspaceId);
    const { pr: pr3 } = await createPr(pg.handle.db, workspaceId);
    const mixed = await seedRun(pg.handle.db, { workspaceId, prId: pr1.id, status: 'running', runs: [{ status: 'done', costUsd: 0.02 }, { status: 'running' }, { status: 'running' }] });
    const allRunning = await seedRun(pg.handle.db, { workspaceId, prId: pr2.id, status: 'running', runs: [{ status: 'running' }, { status: 'running' }] });
    const finishedAt = new Date('2026-12-17T10:00:00.000Z');
    const alreadyDone = await seedRun(pg.handle.db, { workspaceId, prId: pr3.id, status: 'done', completedAt: finishedAt, runs: [{ status: 'done' }] });

    const BOOT = new Date('2026-12-18T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BOOT);
    const app = await boot();

    // the reaper failed the orphaned agent runs, the done one is untouched
    expect((await runRow(mixed.runs[0]!.id)).status).toBe('done');
    expect((await runRow(mixed.runs[1]!.id)).status).toBe('failed');
    // one done + two failed → partial, stamped with the boot time as recovered_at only
    const m = await multiRow(mixed.multi.id);
    expect(m.status).toBe('partial');
    expect(m.recoveredAt?.toISOString()).toBe(BOOT.toISOString());
    expect(m.completedAt).toBeNull();
    // nothing done → failed
    const f = await multiRow(allRunning.multi.id);
    expect([f.status, f.recoveredAt?.toISOString(), f.completedAt]).toEqual(['failed', BOOT.toISOString(), null]);
    // an already finalized run is left alone
    const done = await multiRow(alreadyDone.multi.id);
    expect([done.status, done.recoveredAt, done.completedAt?.toISOString()]).toEqual(['done', null, finishedAt.toISOString()]);
    // the read route reports the recovered run without an elapsed time
    const body = (await app.inject({ method: 'GET', url: `/multi-agent-runs/${mixed.multi.id}` })).json();
    expect([body.elapsed_ms, body.completed_at]).toEqual([null, null]);
    expect(new Date(body.recovered_at).toISOString()).toBe(BOOT.toISOString());

    // a second boot finds nothing running and changes nothing
    vi.setSystemTime(new Date('2026-12-18T13:00:00.000Z'));
    await boot();
    expect((await multiRow(mixed.multi.id)).recoveredAt?.toISOString()).toBe(BOOT.toISOString());
  });

  it('AC-82 finalizing again, or concurrently, leaves the first status, completed_at and recovered_at unchanged', async () => {
    const app = await boot();
    const service = createMultiAgentRunService(app.container);
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const { multi } = await seedRun(pg.handle.db, { workspaceId, prId: pr.id, status: 'running', runs: [{ status: 'done' }, { status: 'failed' }] });

    const T1 = new Date('2026-12-18T14:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T1);
    await Promise.all([service.finalize(multi.id), service.finalize(multi.id)]);
    const first = await multiRow(multi.id);
    // one done + one failed → partial, completed at T1, never recovered
    expect([first.status, first.completedAt?.toISOString(), first.recoveredAt]).toEqual(['partial', T1.toISOString(), null]);

    vi.setSystemTime(new Date('2026-12-18T15:00:00.000Z'));
    await service.finalize(multi.id);
    const again = await multiRow(multi.id);
    // a later finalize does not move completed_at or change the status
    expect([again.status, again.completedAt?.toISOString(), again.recoveredAt]).toEqual(['partial', T1.toISOString(), null]);
  });

  it('AC-82 finalizing a run that boot recovery already closed does not set completed_at', async () => {
    const app = await boot();
    const service = createMultiAgentRunService(app.container);
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const recoveredAt = new Date('2026-12-18T11:00:00.000Z');
    const { multi } = await seedRun(pg.handle.db, { workspaceId, prId: pr.id, status: 'failed', recoveredAt, runs: [{ status: 'failed' }] });
    await service.finalize(multi.id);
    const row = await multiRow(multi.id);
    // recovered runs keep completed_at null and their recovered_at
    expect([row.status, row.completedAt, row.recoveredAt?.toISOString()]).toEqual(['failed', null, recoveredAt.toISOString()]);
  });

  it('AC-125 a completion write on a linked run that is already terminal changes nothing; standalone writes behave as before', async () => {
    const repo = new ReviewRepository(pg.handle.db) as unknown as {
      completeAgentRun(
        runId: string,
        values: { status: 'done' | 'failed' | 'cancelled'; durationMs: number; tokensIn: number; tokensOut: number; findingsCount: number; grounding: string; costUsd?: number | null; error?: string | null },
        opts?: { onlyIfRunning?: boolean },
      ): Promise<void>;
    };
    const late = { status: 'done' as const, durationMs: 900, tokensIn: 1, tokensOut: 1, findingsCount: 0, grounding: '0/0 passed', costUsd: 0.5 };
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const { runs } = await seedRun(pg.handle.db, { workspaceId, prId: pr.id, status: 'running', runs: [{ status: 'cancelled' }, { status: 'running' }] });
    const [cancelled, running] = runs;

    await repo.completeAgentRun(cancelled!.id, late, { onlyIfRunning: true });
    const afterLate = await runRow(cancelled!.id);
    // the cancelled linked run stays cancelled and gets no cost or duration
    expect([afterLate.status, afterLate.costUsd, afterLate.durationMs]).toEqual(['cancelled', null, null]);

    await repo.completeAgentRun(running!.id, late, { onlyIfRunning: true });
    const afterFirst = await runRow(running!.id);
    // the first terminal write on a running linked run is applied
    expect([afterFirst.status, afterFirst.costUsd, afterFirst.durationMs]).toEqual(['done', 0.5, 900]);

    // a second, different terminal write does not replace the first
    await repo.completeAgentRun(running!.id, { ...late, status: 'failed', costUsd: null, error: 'late' }, { onlyIfRunning: true });
    expect((await runRow(running!.id)).status).toBe('done');

    // a standalone run keeps the old unconditional overwrite (no option passed)
    const [standalone] = await pg.handle.db
      .insert(t.agentRuns)
      .values({ workspaceId, prId: pr.id, provider: 'openai', model: 'gpt-4.1', status: 'cancelled', source: 'local' })
      .returning();
    await repo.completeAgentRun(standalone!.id, late);
    expect((await runRow(standalone!.id)).status).toBe('done');
  });
});
