import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr, createWorkspace } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/** GET /repos/:id/multi-agent-runs: newest runs across the PRs of one repo, workspace-scoped. */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

d('multi-agent repo runs (Testcontainers pg)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;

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

  const run = (prId: string, ws: string, ranAt: string) =>
    pg.handle.db
      .insert(t.multiAgentRuns)
      .values({ workspaceId: ws, prId, status: 'done', ranAt: new Date(ranAt), agentCount: 1, concurrencyLimit: 2 })
      .returning();

  it('lists the newest runs first with the PR number and title, and hides other repos and workspaces', async () => {
    const a = await createPr(pg.handle.db, workspaceId);
    const b = await createPr(pg.handle.db, workspaceId);
    const other = await createPr(pg.handle.db, workspaceId);
    const foreign = await createWorkspace(pg.handle.db);
    const foreignPr = await createPr(pg.handle.db, foreign.id);
    const [old] = await run(a.pr.id, workspaceId, '2026-12-01T10:00:00Z');
    const [fresh] = await run(b.pr.id, workspaceId, '2026-12-02T10:00:00Z');
    await run(other.pr.id, workspaceId, '2026-12-03T10:00:00Z');
    await run(foreignPr.pr.id, foreign.id, '2026-12-04T10:00:00Z');

    const res = await app.inject({ method: 'GET', url: `/repos/${a.repo.id}/multi-agent-runs` });
    expect(res.statusCode).toBe(200);
    const rows = res.json() as { id: string; pr_id: string; pr_number: number; pr_title: string }[];
    // only this repo: the run of PR a (the PR b / other helpers create their own repos)
    expect(rows.map((r) => r.id)).toEqual([old!.id]);
    expect(rows[0]).toMatchObject({ pr_id: a.pr.id, pr_number: a.pr.number, pr_title: a.pr.title });
    // the other repo of this workspace has its own list
    const res2 = await app.inject({ method: 'GET', url: `/repos/${b.repo.id}/multi-agent-runs` });
    expect((res2.json() as { id: string }[]).map((r) => r.id)).toEqual([fresh!.id]);
    // a repo of another workspace returns nothing
    const res3 = await app.inject({ method: 'GET', url: `/repos/${foreignPr.repo.id}/multi-agent-runs` });
    expect(res3.json()).toEqual([]);
  });
});
