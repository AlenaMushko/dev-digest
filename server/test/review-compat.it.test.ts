import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { ReviewRunResponse, type LLMProvider } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { createPr } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * POST /pulls/:id/review keeps its contract and its sequential, unlinked
 * behaviour (MCP and the PR page depend on it). The shared fixture
 * mcp/test/fixtures/review-start.json is the single source of the body shape:
 * the MCP unit test parses it with its schema, this test asserts the REAL
 * response has the same key set and value types.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const FIXTURE = JSON.parse(readFileSync(join(__dirname, '../../mcp/test/fixtures/review-start.json'), 'utf8')) as {
  runs: Record<string, unknown>[];
};

const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

const REVIEW = { verdict: 'comment', summary: 'ok', score: 90, findings: [] };
const INTENT = { intent: 'x', in_scope: [], out_of_scope: [], risk_areas: [], confidence: 0.5 };

/** LLM whose calls stay pending until released; `autoRelease` makes it answer at once. */
class DeferredLLM {
  readonly id = 'openai' as const;
  autoRelease = false;
  pending: { model: string; release: () => void }[] = [];
  started: string[] = [];
  inFlight = 0;
  maxInFlight = 0;
  async listModels() {
    return [];
  }
  async complete(): Promise<never> {
    throw new Error('not used');
  }
  async embed() {
    return [];
  }
  completeStructured(req: {
    model: string;
    schema: { parse(x: unknown): unknown; safeParse(x: unknown): { success: boolean } };
  }) {
    // The PR-intent classifier falls back to this provider when no OpenRouter key is stored (CI).
    // It is not a run of the agents under test: answer it at once and keep it out of the counters.
    if (!req.schema.safeParse(REVIEW).success) {
      return Promise.resolve({
        data: req.schema.parse(INTENT),
        model: req.model,
        tokensIn: 1,
        tokensOut: 1,
        costUsd: 0,
        raw: JSON.stringify(INTENT),
        attempts: 1,
      });
    }
    this.started.push(req.model);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise<unknown>((resolve) => {
      const release = () => {
        this.inFlight--;
        this.pending = this.pending.filter((p) => p.model !== req.model);
        resolve({
          data: req.schema.parse(REVIEW),
          model: req.model,
          tokensIn: 1,
          tokensOut: 1,
          costUsd: 0.01,
          raw: JSON.stringify(REVIEW),
          attempts: 1,
        });
      };
      if (this.autoRelease) release();
      else this.pending.push({ model: req.model, release });
    });
  }
}

d('POST /pulls/:id/review compatibility (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let app: FastifyInstance;
  const llm = new DeferredLLM();
  let agentIds: string[] = [];

  beforeAll(async () => {
    pg = await startPg();
    const s = await seed(pg.handle.db);
    workspaceId = s.workspaceId;
    // exactly two enabled agents, so `all: true` targets exactly two
    await pg.handle.db.update(t.agents).set({ enabled: false }).where(eq(t.agents.workspaceId, workspaceId));
    const created = await pg.handle.db
      .insert(t.agents)
      .values([
        { workspaceId, name: 'compat-one', provider: 'openai', model: 'compat-model-1', systemPrompt: 'review', enabled: true },
        { workspaceId, name: 'compat-two', provider: 'openai', model: 'compat-model-2', systemPrompt: 'review', enabled: true },
      ])
      .returning();
    agentIds = created.map((a) => a.id);
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        llm: { openai: llm as unknown as LLMProvider },
        auth: new MockAuthProvider({ id: s.userId, email: 'you@local', name: 'You' }, { id: workspaceId, name: 'default' }),
      },
    });
  });
  afterAll(async () => {
    llm.autoRelease = true;
    for (const p of [...llm.pending]) p.release();
    await app?.close();
    await pg?.stop();
  });

  it('AC-8 AC-114 {all:true} runs the two agents one at a time, with no multi-agent link and no started_at', async () => {
    llm.autoRelease = false;
    llm.started.length = 0;
    llm.maxInFlight = 0;
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const res = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { all: true } });
    // unchanged shape: parses with the existing contract and targets both agents
    expect(res.statusCode).toBe(200);
    const body = ReviewRunResponse.parse(res.json());
    expect(body.runs.map((r) => r.agent_id).sort()).toEqual([...agentIds].sort());

    // the first agent reaches the LLM (the run is set up in the background, over real DB round trips)
    await vi.waitFor(() => expect(llm.pending).toHaveLength(1), { timeout: 60_000, interval: 50 });
    for (let i = 0; i < 12; i++) await pg.handle.db.execute(sql`select 1`);
    // the second agent is still waiting: only one LLM call is in flight
    expect(llm.pending).toHaveLength(1);
    const first = llm.pending[0]!;
    first.release();
    // after the first settled the second one starts
    await vi.waitFor(() => expect(llm.pending).toHaveLength(1), { timeout: 60_000, interval: 50 });
    expect(llm.pending[0]!.model).not.toBe(first.model);
    llm.pending[0]!.release();

    const runs = await waitForPrRuns(pg.handle.db, pr.id, { expected: 2 });
    // never two agents at once
    expect(llm.maxInFlight).toBe(1);
    // standalone runs: no parent, no started_at
    expect(runs.map((r) => [r.multiAgentRunId, r.startedAt])).toEqual([[null, null], [null, null]]);
    expect(runs.map((r) => r.status)).toEqual(['done', 'done']);
  });

  it('AC-110 NFR-8 {agentId} starts exactly one run and the body has the key set and value types of the shared fixture', async () => {
    llm.autoRelease = true;
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const res = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agentIds[0] } });
    expect(res.statusCode).toBe(200);
    const json = res.json() as Record<string, unknown> & { runs: Record<string, unknown>[] };
    // the body parses with the existing ReviewRunResponse contract
    expect(ReviewRunResponse.safeParse(json).success).toBe(true);
    // exactly one run, for the requested agent
    expect(json.runs).toHaveLength(1);
    expect(json.runs[0]!.agent_id).toBe(agentIds[0]);
    // the run has exactly the keys the MCP fixture documents
    expect(Object.keys(json.runs[0]!).sort()).toEqual(Object.keys(FIXTURE.runs[0]!).sort());
    // with the same value types
    const typesOf = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v]));
    expect(typesOf(json.runs[0]!)).toEqual(typesOf(FIXTURE.runs[0]!));
    // every top-level key of the fixture is present in the real body
    expect(Object.keys(FIXTURE).every((k) => k in json)).toBe(true);
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
  });
});
