import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr, createWorkspace } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * GET /agents/run-estimates: per-agent means over the last 10 comparable runs
 * (status done, source local, same provider and model as the agent today).
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

type Db = PgFixture['handle']['db'];
type EstimateRow = {
  agent_id: string;
  provider: string;
  model: string;
  duration_sample_size: number;
  avg_duration_ms: number | null;
  cost_sample_size: number;
  avg_cost_usd: number | null;
};

let seq = 0;
async function mkAgent(db: Db, workspaceId: string, provider: 'openai' | 'anthropic' = 'openai', model = 'gpt-4.1') {
  const [a] = await db
    .insert(t.agents)
    .values({ workspaceId, name: `est-agent-${seq++}`, provider, model, systemPrompt: 'review' })
    .returning();
  return a!;
}

/** Insert one agent run `daysAgo` days before the fixed reference day. */
async function mkRun(
  db: Db,
  o: {
    workspaceId: string;
    agentId: string;
    prId: string;
    daysAgo: number;
    status?: string;
    source?: 'local' | 'ci';
    provider?: string;
    model?: string;
    durationMs?: number | null;
    costUsd?: number | null;
  },
) {
  await db.insert(t.agentRuns).values({
    workspaceId: o.workspaceId,
    agentId: o.agentId,
    prId: o.prId,
    ranAt: new Date(Date.UTC(2026, 11, 18) - o.daysAgo * 86_400_000),
    provider: o.provider ?? 'openai',
    model: o.model ?? 'gpt-4.1',
    status: o.status ?? 'done',
    source: o.source ?? 'local',
    durationMs: o.durationMs === undefined ? 1000 : o.durationMs,
    costUsd: o.costUsd === undefined ? 0.01 : o.costUsd,
  });
}

d('multi-agent run estimates (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    pg = await startPg();
    const s = await seed(pg.handle.db);
    workspaceId = s.workspaceId;
    app = await buildApp({
      config: loadConfig({
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        MULTI_AGENT_CONCURRENCY: '3',
        MULTI_AGENT_GLOBAL_CONCURRENCY: '5',
      } as NodeJS.ProcessEnv),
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

  const estimates = async () => {
    const res = await app.inject({ method: 'GET', url: '/agents/run-estimates' });
    expect(res.statusCode).toBe(200);
    return res.json() as { concurrency_limit: number; global_concurrency_limit: number; window: number; agents: EstimateRow[] };
  };
  const forAgent = (body: { agents: EstimateRow[] }, id: string) => body.agents.find((a) => a.agent_id === id)!;

  it('AC-22 returns the limits, the window and, per agent, sample sizes and means over its last 10 done local runs', async () => {
    const agent = await mkAgent(pg.handle.db, workspaceId);
    const { pr: prA } = await createPr(pg.handle.db, workspaceId);
    const { pr: prB } = await createPr(pg.handle.db, workspaceId);
    // 12 done runs: day i has duration i*1000 ms and cost i*0.01 USD; days 12..1 ago (oldest .. newest)
    for (let i = 12; i >= 1; i--) {
      await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: i % 2 ? prA.id : prB.id, daysAgo: i, durationMs: (13 - i) * 1000, costUsd: (13 - i) * 0.01 });
    }
    // a newer failed run is not part of the history
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: prA.id, daysAgo: 0, status: 'failed', durationMs: 999_999, costUsd: null });
    const body = await estimates();
    // limits and window come from config / spec
    expect([body.concurrency_limit, body.global_concurrency_limit, body.window]).toEqual([3, 5, 10]);
    const est = forAgent(body, agent.id);
    // provider and model are the agent's current ones
    expect([est.provider, est.model]).toEqual(['openai', 'gpt-4.1']);
    // the window keeps the 10 newest done runs (durations 3000..12000 ms, costs 0.03..0.12): the two oldest are dropped
    expect([est.duration_sample_size, est.cost_sample_size]).toEqual([10, 10]);
    expect(est.avg_duration_ms).toBeCloseTo(7500, 6);
    expect(est.avg_cost_usd).toBeCloseTo(0.075, 10);
  });

  it('AC-22 the means skip null values and count each metric on its own', async () => {
    const agent = await mkAgent(pg.handle.db, workspaceId);
    const { pr } = await createPr(pg.handle.db, workspaceId);
    // 10 done runs: durations 1000..10000 all known; costs known only for the 6 newest (0.02 each)
    for (let i = 10; i >= 1; i--) {
      await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: i, durationMs: (11 - i) * 1000, costUsd: i <= 6 ? 0.02 : null });
    }
    const est = forAgent(await estimates(), agent.id);
    // durations: all ten
    expect([est.duration_sample_size, est.avg_duration_ms]).toEqual([10, 5500]);
    // costs: only six are known
    expect(est.cost_sample_size).toBe(6);
    expect(est.avg_cost_usd).toBeCloseTo(0.02, 10);
  });

  it('AC-23 a metric with no sample is null, never 0 (agent without runs; agent with only null costs)', async () => {
    const fresh = await mkAgent(pg.handle.db, workspaceId);
    const nullCosts = await mkAgent(pg.handle.db, workspaceId);
    const { pr } = await createPr(pg.handle.db, workspaceId);
    await mkRun(pg.handle.db, { workspaceId, agentId: nullCosts.id, prId: pr.id, daysAgo: 1, durationMs: 4000, costUsd: null });
    await mkRun(pg.handle.db, { workspaceId, agentId: nullCosts.id, prId: pr.id, daysAgo: 2, durationMs: 2000, costUsd: null });
    const body = await estimates();
    // an agent that never ran is listed with empty samples and null means
    expect(forAgent(body, fresh.id)).toEqual({
      agent_id: fresh.id,
      provider: 'openai',
      model: 'gpt-4.1',
      duration_sample_size: 0,
      avg_duration_ms: null,
      cost_sample_size: 0,
      avg_cost_usd: null,
    });
    const est = forAgent(body, nullCosts.id);
    // durations are known, costs are not: cost mean is null (not 0) with sample size 0
    expect([est.duration_sample_size, est.avg_duration_ms]).toEqual([2, 3000]);
    expect([est.cost_sample_size, est.avg_cost_usd]).toEqual([0, null]);
  });

  it('AC-95 runs of another model or provider, CI runs and non-done runs never count', async () => {
    const agent = await mkAgent(pg.handle.db, workspaceId, 'openai', 'gpt-4.1');
    const { pr } = await createPr(pg.handle.db, workspaceId);
    // the only comparable runs: 2 done local runs of openai / gpt-4.1
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 20, durationMs: 1000, costUsd: 0.01 });
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 19, durationMs: 3000, costUsd: 0.03 });
    // newer runs that must all be excluded (extreme values, so any leak is visible)
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 1, model: 'gpt-3.5', durationMs: 999_000, costUsd: 9 });
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 2, provider: 'anthropic', durationMs: 999_000, costUsd: 9 });
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 3, source: 'ci', durationMs: 999_000, costUsd: 9 });
    for (const [i, status] of ['failed', 'cancelled', 'running'].entries()) {
      await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 4 + i, status, durationMs: 999_000, costUsd: 9 });
    }
    const est = forAgent(await estimates(), agent.id);
    // only the two comparable runs are averaged
    expect([est.duration_sample_size, est.avg_duration_ms]).toEqual([2, 2000]);
    expect(est.cost_sample_size).toBe(2);
    expect(est.avg_cost_usd).toBeCloseTo(0.02, 10);
  });

  it('AC-95 an agent whose model changed starts again with no sample', async () => {
    const agent = await mkAgent(pg.handle.db, workspaceId, 'openai', 'gpt-5-new');
    const { pr } = await createPr(pg.handle.db, workspaceId);
    // history exists, but for the model the agent used before
    await mkRun(pg.handle.db, { workspaceId, agentId: agent.id, prId: pr.id, daysAgo: 1, model: 'gpt-4.1', durationMs: 5000, costUsd: 0.05 });
    const est = forAgent(await estimates(), agent.id);
    // no comparable history → no sample, null means
    expect([est.model, est.duration_sample_size, est.avg_duration_ms, est.cost_sample_size, est.avg_cost_usd]).toEqual(['gpt-5-new', 0, null, 0, null]);
  });

  it('AC-22 lists only the agents of the caller\'s workspace', async () => {
    const foreign = await createWorkspace(pg.handle.db);
    const foreignAgent = await mkAgent(pg.handle.db, foreign.id);
    const mine = await mkAgent(pg.handle.db, workspaceId);
    const body = await estimates();
    // the own agent is listed, the foreign one is not
    expect(body.agents.some((a) => a.agent_id === mine.id)).toBe(true);
    expect(body.agents.some((a) => a.agent_id === foreignAgent.id)).toBe(false);
  });
});
