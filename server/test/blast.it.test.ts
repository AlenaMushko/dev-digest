/**
 * GET /repos/:id/pulls/:number/blast-radius — real Postgres, seeded PR #482.
 * Asserts the contract shape, revision proof, degraded/no-index states, 404,
 * and that the route never touches GitHub (read-only, no sync).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { BlastRadius } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;
const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

d('blast-radius route (Testcontainers pg)', () => {
  let pg: PgFixture;
  let repoId: string;
  let ghTouched = 0;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const [repo] = await pg.handle.db.select().from(t.repos).where(eq(t.repos.name, 'payments-api'));
    repoId = repo!.id;
    // Any property access on the GitHub client means the route reached out: count it.
    const github = new Proxy({}, { get: () => { ghTouched += 1; throw new Error('GitHub must not be called'); } });
    app = await buildApp({ config: config(), db: pg.handle.db, overrides: { github: github as never } });
  });
  afterAll(async () => {
    await pg?.stop();
  });

  const get = (id: string, n: number) => app.inject({ method: 'GET', url: `/repos/${id}/pulls/${n}/blast-radius` });

  it('seeded PR #482: designed numbers, provenance, contract-valid, no GitHub call', async () => {
    const res = await get(repoId, 482);
    expect(res.statusCode).toBe(200);
    const body = BlastRadius.parse(res.json());
    expect(body).toMatchObject({
      head_sha: 'a1b2c3d4e5f6',
      index_sha: 'f00dfeed1234',
      degraded: false,
      reason: null,
      truncated: false,
      stats: { symbols: 2, callers: 6, endpoints: 3, crons: 1 },
    });
    expect(body.indexed_at).not.toBeNull();
    const rl = body.downstream.find((x) => x.symbol === 'rateLimit')!;
    expect(rl.callers.map((c) => `${c.file}:${c.line}`)).toEqual(
      expect.arrayContaining(['src/api/public/index.ts:23', 'src/server.ts:88']),
    );
    expect(rl.endpoints_affected.sort()).toEqual(['GET /api/public/health', 'GET /api/public/items', 'POST /api/public/webhooks']);
    expect(rl.crons_affected).toEqual(['reset-rate-buckets (hourly)']);
    expect(ghTouched).toBe(0);
  });

  it('unproven file revision → head_sha null (files still used)', async () => {
    await pg.handle.db.update(t.pullRequests).set({ filesHeadSha: null }).where(eq(t.pullRequests.number, 482));
    const body = BlastRadius.parse((await get(repoId, 482)).json());
    expect(body.head_sha).toBeNull();
    expect(body.stats.symbols).toBe(2);
    await pg.handle.db.update(t.pullRequests).set({ filesHeadSha: 'a1b2c3d4e5f6' }).where(eq(t.pullRequests.number, 482));
  });

  it('no index for the repo → degraded no_data, empty downstream, null provenance', async () => {
    await pg.handle.db.delete(t.repoIndexState).where(eq(t.repoIndexState.repoId, repoId));
    const body = BlastRadius.parse((await get(repoId, 482)).json());
    expect(body).toMatchObject({ degraded: true, reason: 'no_data', downstream: [], index_sha: null, indexed_at: null });
    expect(ghTouched).toBe(0);
  });

  it('a PR of another workspace is 404 (workspace-scoped)', async () => {
    const [other] = await pg.handle.db.insert(t.workspaces).values({ name: 'other', slug: 'other-ws' } as never).returning();
    await pg.handle.db.update(t.pullRequests).set({ workspaceId: other!.id }).where(eq(t.pullRequests.number, 482));
    expect((await get(repoId, 482)).statusCode).toBe(404);
    const [ws] = await pg.handle.db.select().from(t.workspaces).where(eq(t.workspaces.id, (await pg.handle.db.select().from(t.repos).where(eq(t.repos.id, repoId)))[0]!.workspaceId));
    await pg.handle.db.update(t.pullRequests).set({ workspaceId: ws!.id }).where(eq(t.pullRequests.number, 482));
    expect((await get(repoId, 482)).statusCode).toBe(200);
  });

  it('unknown PR → 404; invalid ids → 422', async () => {
    expect((await get(repoId, 99999)).statusCode).toBe(404);
    expect((await get('00000000-0000-4000-8000-000000000000', 482)).statusCode).toBe(404);
    expect((await get('not-a-uuid', 482)).statusCode).toBe(422);
  });
});
