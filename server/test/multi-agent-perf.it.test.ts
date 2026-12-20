import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * NFR-2 (opt-in, `PERF=1`): launch p95 <= 500 ms and read p95 <= 300 ms on a
 * local database, with a run of 8 agents. Not a gate; the result goes in the PR.
 */
const enabled = process.env.PERF === '1' && (await dockerAvailable());
const d = enabled ? describe : describe.skip;

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;

d('multi-agent API latency (NFR-2)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let userId: string;

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId, userId } = await seed(pg.handle.db));
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient(),
        auth: new MockAuthProvider({ id: userId, email: 'you@local', name: 'You' }, { id: workspaceId, name: 'default' }),
      },
    });
  });
  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('NFR-2 POST p95 <= 500 ms and GET p95 <= 300 ms for 8 agents', async () => {
    const agents = await pg.handle.db
      .insert(t.agents)
      .values(
        Array.from({ length: 8 }, (_, i) => ({
          workspaceId,
          name: `perf-agent-${i}`,
          provider: 'openai' as const,
          model: 'gpt-4.1',
          systemPrompt: 'review',
        })),
      )
      .returning();
    const post: number[] = [];
    const get: number[] = [];
    for (let i = 0; i < 20; i++) {
      const { pr } = await createPr(pg.handle.db, workspaceId);
      const t0 = performance.now();
      const res = await app.inject({
        method: 'POST',
        url: `/pulls/${pr.id}/multi-agent-run`,
        payload: { agent_ids: agents.map((a) => a.id) },
      });
      post.push(performance.now() - t0);
      expect(res.statusCode).toBe(200);
      const t1 = performance.now();
      const read = await app.inject({ method: 'GET', url: `/multi-agent-runs/${res.json().id}` });
      get.push(performance.now() - t1);
      expect(read.statusCode).toBe(200);
    }
    expect(p95(post)).toBeLessThanOrEqual(500);
    expect(p95(get)).toBeLessThanOrEqual(300);
  });
});
