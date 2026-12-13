import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

/**
 * History / detail / compare / dashboard routes (spec AC-31, AC-51) against a real Postgres.
 * Runs are inserted directly: no model is involved.
 */

const CONFIG = { provider: 'openai', model: 'm', system_prompt: 'prompt', output_schema: null, strategy: 'single-pass', skills: [] };
const HEAVY = ['cases_snapshot', 'agent_config', 'results', 'findings', 'dataset_hash', 'config_hash'];

function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  }
  return out;
}

d('eval routes (Postgres)', () => {
  let pg: PgFixture;
  let ws: string;
  let agentId: string;
  let otherAgentId: string;
  let foreignRunId: string;
  const ids: string[] = [];

  async function addRun(over: Partial<typeof t.evalRuns.$inferInsert> & { results?: boolean } = {}) {
    const { results, ...rest } = over;
    const [r] = await pg.handle.db
      .insert(t.evalRuns)
      .values({
        workspaceId: ws, agentId, scope: 'all', status: 'succeeded', provider: 'openai', model: 'm', agentVersion: 1,
        datasetHash: 'd'.repeat(64), configHash: 'c'.repeat(64), agentConfig: CONFIG, casesSnapshot: [{ id: 'c1', name: 'one' }],
        casesTotal: 1, casesPassed: 1, recall: 0.8, precision: 0.9, groundingPassRate: 0.95,
        finishedAt: new Date(), ...rest,
      })
      .returning();
    if (results !== false) {
      await pg.handle.db.insert(t.evalRunResults).values({
        runId: r!.id, caseId: '11111111-1111-4111-8111-111111111111', caseName: 'one', status: 'pass', findings: [{ secret: 'x' }], dropped: [], pass: true,
      });
    }
    return r!;
  }

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId: ws } = await seed(pg.handle.db));
    const agents = await pg.handle.db.select().from(t.agents).where(eq(t.agents.workspaceId, ws));
    agentId = agents.find((a) => a.name === 'Security Reviewer')!.id;
    otherAgentId = agents.find((a) => a.name === 'General Reviewer')!.id;
    // 25 old-to-new runs for the Security Reviewer, plus one single-case run
    for (let i = 0; i < 25; i++) {
      const r = await addRun({ agentVersion: i + 1, createdAt: new Date(Date.now() - (25 - i) * 60_000), datasetHash: i < 24 ? 'd'.repeat(64) : 'e'.repeat(64) });
      ids.push(r.id);
    }
    await addRun({ scope: 'case', createdAt: new Date() });
    // an old run, to exercise `days`
    await addRun({ agentVersion: 99, createdAt: new Date('2025-01-01T00:00:00Z') });
    // a run of another agent, and a run in another workspace
    ids.push((await addRun({ agentId: otherAgentId })).id);
    const [ws2] = await pg.handle.db.insert(t.workspaces).values({ name: 'other-ws' }).returning();
    const [a2] = await pg.handle.db
      .insert(t.agents)
      .values({ workspaceId: ws2!.id, name: 'Foreign', provider: 'openai', model: 'm', systemPrompt: 'p', enabled: true, version: 1 })
      .returning();
    foreignRunId = (await addRun({ workspaceId: ws2!.id, agentId: a2!.id })).id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  const app = () =>
    buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: { git: new MockGitClient(), github: new MockGitHubClient() },
    });

  it('AC-31 lists runs newest first, scope=all only, 20 by default and at most 50', async () => {
    const a = await app();
    const defRes = await a.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs` });
    // the history route exists
    expect(defRes.statusCode).toBe(200);
    const def = defRes.json() as { scope: string; agent_version: number; created_at: string }[];
    // default page size
    expect(def).toHaveLength(20);
    // never a single-case run
    expect(def.every((r) => r.scope === 'all')).toBe(true);
    // newest first
    const times = def.map((r) => r.created_at);
    expect(times).toEqual([...times].sort().reverse());
    // an explicit limit is honoured
    const five = (await a.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs?limit=5` })).json();
    expect(Array.isArray(five) && five.length).toBe(5);
    // above 50 is rejected or clamped, never served in full
    const big = await a.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs?limit=500` });
    expect(big.statusCode === 422 || big.statusCode === 400 || (big.json() as unknown[]).length <= 50).toBe(true);
    await a.close();
  });

  it('AC-31 filters by days', async () => {
    const a = await app();
    const allRes = await a.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs?limit=50` });
    expect(allRes.statusCode).toBe(200);
    const all = allRes.json() as { agent_version: number }[];
    // without a filter the 2025 run is included
    expect(all.some((r) => r.agent_version === 99)).toBe(true);
    const recentRes = await a.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs?limit=50&days=30` });
    expect(recentRes.statusCode).toBe(200);
    const recent = recentRes.json() as { agent_version: number }[];
    // 30 days back from "now" excludes the 2025 run
    expect(recent.some((r) => r.agent_version === 99)).toBe(false);
    await a.close();
  });

  it('AC-31 returns a run with its config snapshot and per-case results, and no full hashes', async () => {
    const a = await app();
    const res = await a.inject({ method: 'GET', url: `/eval-runs/${ids[0]}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // detail carries config and results
    expect(body.agent_config).toMatchObject({ system_prompt: 'prompt' });
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ name: 'one', status: 'pass' });
    // versions are 8-character prefixes, full hashes never leave the server
    expect(body.dataset_version).toBe('d'.repeat(8));
    expect(keysDeep(body).has('dataset_hash')).toBe(false);
    expect(keysDeep(body).has('config_hash')).toBe(false);
    await a.close();
  });

  it('AC-31 compares two runs of one agent and keeps /eval-runs/compare ahead of /eval-runs/:id', async () => {
    const a = await app();
    const res = await a.inject({ method: 'GET', url: `/eval-runs/compare?a=${ids[0]}&b=${ids[24]}` });
    // not swallowed by the :id route
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // datasets differ between run 0 and run 24
    expect(body.warnings).toContain('dataset_mismatch');
    expect(body.per_case).toEqual([{ case_id: '11111111-1111-4111-8111-111111111111', name: 'one', a: 'pass', b: 'pass' }]);
    // runs of two different agents: 422
    const cross = await a.inject({ method: 'GET', url: `/eval-runs/compare?a=${ids[0]}&b=${ids[25]}` });
    expect(cross.statusCode).toBe(422);
    await a.close();
  });

  it('AC-31 serves the all-agents dashboard and the single-agent dashboard', async () => {
    const a = await app();
    const allRes = await a.inject({ method: 'GET', url: '/eval/dashboard' });
    expect(allRes.statusCode).toBe(200);
    const all = allRes.json();
    // one row per agent of the workspace
    expect(all.kind).toBe('all');
    expect(all.agents.map((r: { agent_id: string }) => r.agent_id)).toEqual(expect.arrayContaining([agentId, otherAgentId]));
    const oneRes = await a.inject({ method: 'GET', url: `/eval/dashboard?agent_id=${agentId}` });
    expect(oneRes.statusCode).toBe(200);
    const one = oneRes.json();
    // single agent: current run, trend and recent runs
    expect(one.kind).toBe('agent');
    expect(one.agent_id).toBe(agentId);
    expect(one.current).not.toBeNull();
    expect(one.trend.length).toBeGreaterThan(1);
    // the newest run changed the dataset, so the delta is withheld with a reason
    expect([one.delta, one.delta_reason]).toEqual([null, 'dataset_changed']);
    await a.close();
  });

  it('AC-31 answers 404 for unknown and foreign-workspace ids on every route', async () => {
    const a = await app();
    const ghost = '00000000-0000-4000-8000-000000000000';
    const get = async (url: string) => (await a.inject({ method: 'GET', url })).statusCode;
    // control: a run of this workspace is served, so the 404s below are real lookups
    expect(await get(`/eval-runs/${ids[0]}`)).toBe(200);
    // unknown ids
    expect(await get(`/eval-runs/${ghost}`)).toBe(404);
    expect(await get(`/agents/${ghost}/eval-runs`)).toBe(404);
    expect(await get(`/eval/dashboard?agent_id=${ghost}`)).toBe(404);
    expect(await get(`/eval-runs/compare?a=${ids[0]}&b=${ghost}`)).toBe(404);
    // a run of another workspace is invisible, alone or inside a compare
    expect(await get(`/eval-runs/${foreignRunId}`)).toBe(404);
    expect(await get(`/eval-runs/compare?a=${ids[0]}&b=${foreignRunId}`)).toBe(404);
    // so is an agent of another workspace
    const foreignAgent = (await pg.handle.db.select().from(t.agents).where(eq(t.agents.name, 'Foreign')))[0]!.id;
    expect(await get(`/agents/${foreignAgent}/eval-runs`)).toBe(404);
    // and a foreign case cannot be changed or deleted
    const [foreignCase] = await pg.handle.db
      .insert(t.evalCases)
      .values({ workspaceId: (await pg.handle.db.select().from(t.workspaces).where(eq(t.workspaces.name, 'other-ws')))[0]!.id, ownerKind: 'agent', ownerId: foreignAgent, name: 'foreign-case' })
      .returning();
    expect((await a.inject({ method: 'DELETE', url: `/eval-cases/${foreignCase!.id}` })).statusCode).toBe(404);
    expect(
      (await a.inject({ method: 'PUT', url: `/eval-cases/${foreignCase!.id}`, payload: { name: 'x', input_diff: '', expected_output: [] } })).statusCode,
    ).toBe(404);
    const stillThere = await pg.handle.db.select().from(t.evalCases).where(and(eq(t.evalCases.id, foreignCase!.id)));
    // the foreign case was not touched
    expect(stillThere).toHaveLength(1);
    await a.close();
  });

  it('AC-51 keeps snapshots, config, per-case results and findings out of list, history and dashboard payloads', async () => {
    const a = await app();
    const urls = [
      `/agents/${agentId}/eval-runs?limit=50`,
      '/eval/dashboard',
      `/eval/dashboard?agent_id=${agentId}`,
      `/agents/${agentId}/eval-cases`,
    ];
    for (const url of urls) {
      const res = await a.inject({ method: 'GET', url });
      // the route exists
      expect({ url, status: res.statusCode }).toEqual({ url, status: 200 });
      // no heavy key anywhere in the payload
      expect({ url, heavy: [...keysDeep(res.json())].filter((k) => HEAVY.includes(k)) }).toEqual({ url, heavy: [] });
    }
    await a.close();
  });
});
