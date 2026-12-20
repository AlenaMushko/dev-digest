import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq, count, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createPr, createWorkspace } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockAuthProvider } from '../src/adapters/mocks.js';
import { ReviewRepository } from '../src/modules/reviews/repository.js';
import { ReviewService } from '../src/modules/reviews/service.js';
import * as t from '../src/db/schema.js';

/**
 * Multi-agent run API against real Postgres (Testcontainers, mock LLM).
 * Covers launch, validation, idempotency, concurrency guards, reads, cost and
 * time reporting, attribution and error redaction. The LLM is a gated fake: it
 * holds every call until the test opens the gate, so runs stay `running` as
 * long as a test needs and no sleeps are used.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

const REVIEW = {
  verdict: 'comment',
  summary: 'ok',
  score: 80,
  findings: [
    {
      id: 'f1',
      severity: 'WARNING',
      category: 'security',
      title: 'Hardcoded Stripe secret key',
      file: 'src/config.ts',
      start_line: 11,
      end_line: 11,
      rationale: 'A key is committed.',
      confidence: 0.9,
      kind: 'finding',
    },
  ],
};

class GatedLLM {
  readonly id = 'openai' as const;
  calls = 0;
  private gate: Promise<void> | null = null;
  private openGate: (() => void) | null = null;
  hold() {
    this.gate = new Promise<void>((r) => {
      this.openGate = r;
    });
  }
  open() {
    this.openGate?.();
    this.gate = null;
  }
  async listModels() {
    return [];
  }
  async complete(): Promise<never> {
    throw new Error('not used');
  }
  async embed() {
    return [];
  }
  async completeStructured(req: { model: string; schema: { parse(x: unknown): unknown } }) {
    this.calls++;
    if (this.gate) await this.gate;
    return {
      data: req.schema.parse(REVIEW),
      model: req.model,
      tokensIn: 1,
      tokensOut: 1,
      costUsd: 0.01,
      raw: JSON.stringify(REVIEW),
      attempts: 1,
    };
  }
}

type Db = PgFixture['handle']['db'];
let seq = 0;

async function mkAgents(db: Db, workspaceId: string, n: number, enabled = true) {
  return db
    .insert(t.agents)
    .values(
      Array.from({ length: n }, () => ({
        workspaceId,
        name: `ma-agent-${seq++}`,
        provider: 'openai' as const,
        model: 'gpt-4.1',
        systemPrompt: 'review the diff',
        enabled,
      })),
    )
    .returning();
}

type SeedRun = {
  agentId?: string | null;
  status: string;
  provider?: string;
  model?: string;
  costUsd?: number | null;
  error?: string | null;
  startedAt?: Date | null;
  durationMs?: number | null;
};

async function seedMulti(
  db: Db,
  o: {
    workspaceId: string;
    prId: string;
    status: 'running' | 'done' | 'partial' | 'failed';
    ranAt?: Date;
    completedAt?: Date | null;
    recoveredAt?: Date | null;
    runs: SeedRun[];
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
        agentId: r.agentId ?? null,
        multiAgentRunId: multi!.id,
        provider: r.provider ?? 'openai',
        model: r.model ?? 'gpt-4.1',
        status: r.status,
        costUsd: r.costUsd ?? null,
        error: r.error ?? null,
        startedAt: r.startedAt ?? null,
        durationMs: r.durationMs ?? null,
        source: 'local' as const,
      })),
    )
    .returning();
  return { multi: multi!, runs };
}

async function seedReview(
  db: Db,
  o: {
    workspaceId: string;
    prId: string;
    agentId: string | null;
    runId: string;
    findings: {
      file?: string;
      startLine?: number;
      endLine?: number;
      severity?: string;
      category?: string;
      title?: string;
      confidence?: number;
      suggestion?: string | null;
      acceptedAt?: Date | null;
    }[];
  },
) {
  const [review] = await db
    .insert(t.reviews)
    .values({ workspaceId: o.workspaceId, prId: o.prId, agentId: o.agentId, runId: o.runId, kind: 'review', verdict: 'comment', summary: 's', score: 80 })
    .returning();
  const findings = await db
    .insert(t.findings)
    .values(
      o.findings.map((f) => ({
        reviewId: review!.id,
        file: f.file ?? 'src/config.ts',
        startLine: f.startLine ?? 11,
        endLine: f.endLine ?? 11,
        severity: f.severity ?? 'WARNING',
        category: f.category ?? 'security',
        title: f.title ?? 'Hardcoded Stripe secret key',
        rationale: 'because',
        suggestion: f.suggestion ?? null,
        confidence: f.confidence ?? 0.9,
        acceptedAt: f.acceptedAt ?? null,
      })),
    )
    .returning();
  return { review: review!, findings };
}

const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

d('multi-agent run API (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let userId: string;
  const apps: FastifyInstance[] = [];
  const llms: GatedLLM[] = [];
  const launched: { app: FastifyInstance; id: string }[] = [];

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId, userId } = await seed(pg.handle.db));
  });
  afterAll(async () => {
    await pg?.stop();
  });
  afterEach(async () => {
    // let every launched run finish before the next test (and before the container stops)
    for (const l of llms) l.open();
    for (const { app, id } of launched) {
      await vi
        .waitFor(async () => expect((await getRun(app, id)).json().status).not.toBe('running'), { timeout: 30_000 })
        .catch(() => undefined);
    }
    launched.length = 0;
    llms.length = 0;
    for (const a of apps) await a.close();
    apps.length = 0;
  });

  async function appFor(opts: { hold?: boolean; env?: Record<string, string>; ws?: { id: string; name: string } } = {}) {
    const llm = new GatedLLM();
    if (opts.hold) llm.hold();
    llms.push(llm);
    const config = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      MULTI_AGENT_CONCURRENCY: '3',
      MULTI_AGENT_GLOBAL_CONCURRENCY: '5',
      ...opts.env,
    } as NodeJS.ProcessEnv);
    const app = await buildApp({
      config,
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        llm: { openai: llm as unknown as LLMProvider },
        auth: new MockAuthProvider({ id: userId, email: 'you@local', name: 'You' }, opts.ws ?? { id: workspaceId, name: 'default' }),
      },
    });
    apps.push(app);
    return { app, llm };
  }

  /** POST the launch route. `agentIds` is the agent_ids array, or a whole body object. */
  async function post(app: FastifyInstance, prId: string, agentIds: unknown, key?: string) {
    const isBody = typeof agentIds === 'object' && agentIds !== null && !Array.isArray(agentIds);
    const res = await app.inject({
      method: 'POST',
      url: `/pulls/${prId}/multi-agent-run`,
      payload: (isBody ? agentIds : { agent_ids: agentIds }) as Record<string, unknown>,
      ...(key !== undefined ? { headers: { 'idempotency-key': key } } : {}),
    });
    if (res.statusCode === 200) launched.push({ app, id: res.json().id });
    return res;
  }
  const getRun = (app: FastifyInstance, id: string) => app.inject({ method: 'GET', url: `/multi-agent-runs/${id}` });
  async function waitTerminal(app: FastifyInstance, id: string) {
    await vi.waitFor(async () => expect((await getRun(app, id)).json().status).not.toBe('running'), { timeout: 30_000 });
    return (await getRun(app, id)).json();
  }
  async function counts(prId: string) {
    const db = pg.handle.db;
    const [m] = await db.select({ n: count() }).from(t.multiAgentRuns).where(eq(t.multiAgentRuns.prId, prId));
    const [r] = await db.select({ n: count() }).from(t.agentRuns).where(eq(t.agentRuns.prId, prId));
    return { multi: m!.n, runs: r!.n };
  }

  // -------------------------------------------------------------- launch

  it('AC-1 launch returns a running run with the limits and columns in request order (N=1 and N=8)', async () => {
    const { app } = await appFor({ hold: true });
    for (const n of [1, 8]) {
      const { pr } = await createPr(pg.handle.db, workspaceId);
      const agents = await mkAgents(pg.handle.db, workspaceId, n);
      // request order is deliberately not creation order
      const ids = [...agents].reverse().map((a) => a.id);
      const res = await post(app, pr.id, ids);
      // accepted
      expect(res.statusCode).toBe(200);
      const body = res.json();
      // the run is running and knows its size and limits (L=3, G=5 from the config)
      expect([body.status, body.agent_count, body.concurrency_limit, body.global_concurrency_limit]).toEqual(['running', n, 3, 5]);
      // columns follow the request order
      expect(body.columns.map((c: { agent_id: string }) => c.agent_id)).toEqual(ids);
      // each column is queued or running
      expect(body.columns.every((c: { status: string }) => ['queued', 'running'].includes(c.status))).toBe(true);
    }
  });

  it('AC-2 one multi_agent_runs row and one linked agent_runs row per agent are persisted', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 3);
    const res = await post(app, pr.id, agents.map((a) => a.id));
    expect(res.statusCode).toBe(200);
    const multiId = res.json().id;
    const multis = await pg.handle.db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.prId, pr.id));
    // exactly one parent row
    expect(multis).toHaveLength(1);
    expect(multis[0]).toMatchObject({ id: multiId, status: 'running', agentCount: 3, concurrencyLimit: 3, workspaceId });
    const runs = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, pr.id));
    // exactly one child per requested agent, each linked to the parent
    expect(runs).toHaveLength(3);
    expect(runs.every((r) => r.multiAgentRunId === multiId)).toBe(true);
    expect(runs.map((r) => r.agentId).sort()).toEqual(agents.map((a) => a.id).sort());
  });

  it('AC-3 an invalid agent_ids list gets 400 invalid_multi_agent_request and creates no rows', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a] = await mkAgents(pg.handle.db, workspaceId, 1);
    const bodies: unknown[] = [
      { agent_ids: [] },
      { agent_ids: Array.from({ length: 9 }, (_, i) => uuidOf(i + 1)) },
      { agent_ids: [a!.id, a!.id] },
      { agent_ids: ['not-a-uuid'] },
      { agent_ids: 'abc' },
      { other: 1 },
    ];
    for (const body of bodies) {
      const res = await post(app, pr.id, body);
      // refused with the documented status and code (not 422)
      expect([res.statusCode, res.json().error?.code]).toEqual([400, 'invalid_multi_agent_request']);
    }
    // nothing was persisted
    expect(await counts(pr.id)).toEqual({ multi: 0, runs: 0 });
  });

  it('AC-4 an agent of another workspace or an unknown agent gets 404 agent_not_found and creates no rows', async () => {
    const { app } = await appFor({ hold: true });
    const foreign = await createWorkspace(pg.handle.db);
    const [foreignAgent] = await mkAgents(pg.handle.db, foreign.id, 1);
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [mine] = await mkAgents(pg.handle.db, workspaceId, 1);
    for (const ids of [[foreignAgent!.id], [mine!.id, foreignAgent!.id], [uuidOf(4242)]]) {
      const res = await post(app, pr.id, ids);
      // not found, without revealing which workspace owns the agent
      expect([res.statusCode, res.json().error?.code]).toEqual([404, 'agent_not_found']);
    }
    // nothing was persisted
    expect(await counts(pr.id)).toEqual({ multi: 0, runs: 0 });
  });

  it('AC-5 an unknown PR or a PR of another workspace gets 404 and creates no rows', async () => {
    const { app } = await appFor({ hold: true });
    const foreign = await createWorkspace(pg.handle.db);
    const { pr: foreignPr } = await createPr(pg.handle.db, foreign.id);
    const [mine] = await mkAgents(pg.handle.db, workspaceId, 1);
    for (const prId of [uuidOf(9999), foreignPr.id]) {
      const res = await post(app, prId, [mine!.id]);
      // PR not visible to this workspace
      expect(res.statusCode).toBe(404);
    }
    // no rows were created for the foreign PR either
    expect(await counts(foreignPr.id)).toEqual({ multi: 0, runs: 0 });
  });

  it('AC-6 a launch while a run is running gets 409 multi_agent_run_in_progress with that run id and no new rows', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2);
    const first = await post(app, pr.id, agents.map((a) => a.id), 'key-first');
    expect(first.statusCode).toBe(200);
    const before = await counts(pr.id);
    const second = await post(app, pr.id, agents.map((a) => a.id), 'key-second');
    // refused, pointing at the running run
    expect([second.statusCode, second.json().error?.code]).toEqual([409, 'multi_agent_run_in_progress']);
    expect(second.json().error?.details?.multi_agent_run_id).toBe(first.json().id);
    // no rows were added
    expect(await counts(pr.id)).toEqual(before);
  });

  it('AC-6 two racing launches with different keys: exactly one wins, the other gets 409, and only one run is stored', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2);
    const ids = agents.map((a) => a.id);
    const [r1, r2] = await Promise.all([post(app, pr.id, ids, 'race-a'), post(app, pr.id, ids, 'race-b')]);
    // one 200 and one 409
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    const winner = r1.statusCode === 200 ? r1 : r2;
    const loser = r1.statusCode === 200 ? r2 : r1;
    // the loser names the winner
    expect(loser.json().error?.code).toBe('multi_agent_run_in_progress');
    expect(loser.json().error?.details?.multi_agent_run_id).toBe(winner.json().id);
    // one parent and two children, not two parents
    expect(await counts(pr.id)).toEqual({ multi: 1, runs: 2 });
  });

  it('AC-7 the 11th launch request within a minute gets 429', async () => {
    const { app } = await appFor({ hold: true, env: { NODE_ENV: 'development' } });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a] = await mkAgents(pg.handle.db, workspaceId, 1);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await post(app, pr.id, [a!.id], `rate-${i}`)).statusCode);
    // the first ten pass the rate limit (they are 200 or 409, never 429)
    expect(statuses.slice(0, 10).includes(429)).toBe(false);
    // the excess request is rate-limited
    expect(statuses[10]).toBe(429);
  });

  it('AC-98 an explicitly selected disabled agent is accepted', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2, false);
    const res = await post(app, pr.id, agents.map((a) => a.id));
    // disabled agents run when picked explicitly, as /review does for one agent
    expect(res.statusCode).toBe(200);
    expect(res.json().columns).toHaveLength(2);
  });

  // ----------------------------------------------------- atomicity (AC-68)

  it('AC-68 a failing 2nd child insert rolls everything back and starts no execution (after a control launch that succeeds)', async () => {
    // control: without the trigger a launch persists the parent and every child
    const { app: controlApp } = await appFor({ hold: true });
    const { pr: controlPr } = await createPr(pg.handle.db, workspaceId);
    const controlAgents = await mkAgents(pg.handle.db, workspaceId, 3);
    const control = await post(controlApp, controlPr.id, controlAgents.map((a) => a.id));
    // the control launch is accepted and persisted as 1 parent + 3 children
    expect(control.statusCode).toBe(200);
    expect(await counts(controlPr.id)).toEqual({ multi: 1, runs: 3 });

    // now a second app (own LLM spy) and a trigger that fails the 2nd linked child insert
    const { app, llm } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 3);
    await pg.handle.db.execute(sql`
      CREATE OR REPLACE FUNCTION ma_fail_second_child() RETURNS trigger AS $$
      BEGIN
        IF NEW.multi_agent_run_id IS NOT NULL AND EXISTS (SELECT 1 FROM agent_runs WHERE multi_agent_run_id = NEW.multi_agent_run_id) THEN
          RAISE EXCEPTION 'injected failure on the second linked insert';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await pg.handle.db.execute(sql`CREATE TRIGGER ma_fail_second_child_trg BEFORE INSERT ON agent_runs FOR EACH ROW EXECUTE FUNCTION ma_fail_second_child()`);
    try {
      const res = await post(app, pr.id, agents.map((a) => a.id), 'rollback-key');
      // the request fails (a server error, not a success)
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      // neither the parent nor the first child remains
      expect(await counts(pr.id)).toEqual({ multi: 0, runs: 0 });
      // give a wrongly started background run time to reach its first LLM call (each round trip lets it progress)
      for (let i = 0; i < 12; i++) await pg.handle.db.execute(sql`select 1`);
      // and no agent of the failed request was executed
      expect(llm.calls).toBe(0);
    } finally {
      await pg.handle.db.execute(sql`DROP TRIGGER IF EXISTS ma_fail_second_child_trg ON agent_runs`);
      await pg.handle.db.execute(sql`DROP FUNCTION IF EXISTS ma_fail_second_child()`);
    }
  });

  // ----------------------------------------------------------- idempotency

  it('AC-70 the same key, PR and agents replays the existing run (running and after done) without new rows', async () => {
    const { app, llm } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2);
    const ids = agents.map((a) => a.id);
    const first = await post(app, pr.id, ids, 'idem-1');
    const replay = await post(app, pr.id, ids, 'idem-1');
    // 200 with the very same run while it is running
    expect([replay.statusCode, replay.json().id]).toEqual([200, first.json().id]);
    llm.open();
    const done = await waitTerminal(app, first.json().id);
    const afterDone = await post(app, pr.id, ids, 'idem-1');
    // after completion the same key returns the finished run in its current state
    expect([afterDone.statusCode, afterDone.json().id, afterDone.json().status]).toEqual([200, first.json().id, done.status]);
    // still one parent and two children
    expect(await counts(pr.id)).toEqual({ multi: 1, runs: 2 });
  });

  it('AC-70 two concurrent first uses of one key create exactly one run', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2);
    const ids = agents.map((a) => a.id);
    const [r1, r2] = await Promise.all([post(app, pr.id, ids, 'idem-race'), post(app, pr.id, ids, 'idem-race')]);
    // both answers are 200 and name the same run (one created it, the other replayed it)
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect(r1.json().id).toBe(r2.json().id);
    expect(await counts(pr.id)).toEqual({ multi: 1, runs: 2 });
  });

  it('AC-71 the same key with other agent_ids or another PR gets 422 idempotency_key_reused and creates no rows', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const { pr: pr2 } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 3);
    const first = await post(app, pr.id, [agents[0]!.id, agents[1]!.id], 'idem-reuse');
    expect(first.statusCode).toBe(200);
    const otherAgents = await post(app, pr.id, [agents[0]!.id, agents[2]!.id], 'idem-reuse');
    // different agent set under the same key
    expect([otherAgents.statusCode, otherAgents.json().error?.code]).toEqual([422, 'idempotency_key_reused']);
    const otherOrder = await post(app, pr.id, [agents[1]!.id, agents[0]!.id], 'idem-reuse');
    // the same agents in another order are a different request
    expect([otherOrder.statusCode, otherOrder.json().error?.code]).toEqual([422, 'idempotency_key_reused']);
    const otherPr = await post(app, pr2.id, [agents[0]!.id, agents[1]!.id], 'idem-reuse');
    // the same agents on another PR
    expect([otherPr.statusCode, otherPr.json().error?.code]).toEqual([422, 'idempotency_key_reused']);
    // nothing new was created
    expect(await counts(pr.id)).toEqual({ multi: 1, runs: 2 });
    expect(await counts(pr2.id)).toEqual({ multi: 0, runs: 0 });
  });

  it('AC-72 an empty, 129-character or non-[A-Za-z0-9_-] Idempotency-Key gets 400 invalid_idempotency_key', async () => {
    const { app } = await appFor({ hold: true });
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a] = await mkAgents(pg.handle.db, workspaceId, 1);
    for (const key of ['', 'k'.repeat(129), 'a b']) {
      const res = await post(app, pr.id, [a!.id], key);
      // refused with the documented code
      expect([res.statusCode, res.json().error?.code]).toEqual([400, 'invalid_idempotency_key']);
    }
    // nothing was persisted
    expect(await counts(pr.id)).toEqual({ multi: 0, runs: 0 });
    // a 128-character key is fine
    expect((await post(app, pr.id, [a!.id], 'k'.repeat(128))).statusCode).toBe(200);
  });

  it('AC-73 requests without a key are independent launches (a second one after completion creates a new run)', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const agents = await mkAgents(pg.handle.db, workspaceId, 2);
    const ids = agents.map((a) => a.id);
    const first = await post(app, pr.id, ids);
    expect(first.statusCode).toBe(200);
    await waitTerminal(app, first.json().id);
    const second = await post(app, pr.id, ids);
    // a fresh run, not a replay
    expect(second.statusCode).toBe(200);
    expect(second.json().id).not.toBe(first.json().id);
    expect(await counts(pr.id)).toEqual({ multi: 2, runs: 4 });
  });

  it('AC-116 the same Idempotency-Key in two workspaces creates a run in each', async () => {
    const foreign = await createWorkspace(pg.handle.db);
    const { app: appA } = await appFor({ hold: true });
    const { app: appB } = await appFor({ hold: true, ws: { id: foreign.id, name: foreign.name } });
    const { pr: prA } = await createPr(pg.handle.db, workspaceId);
    const { pr: prB } = await createPr(pg.handle.db, foreign.id);
    const [agentA] = await mkAgents(pg.handle.db, workspaceId, 1);
    const [agentB] = await mkAgents(pg.handle.db, foreign.id, 1);
    const a = await post(appA, prA.id, [agentA!.id], 'shared-key');
    const b = await post(appB, prB.id, [agentB!.id], 'shared-key');
    // both launches succeed
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    // and they are two different runs, one per workspace
    expect(a.json().id).not.toBe(b.json().id);
    expect(await counts(prA.id)).toEqual({ multi: 1, runs: 1 });
    expect(await counts(prB.id)).toEqual({ multi: 1, runs: 1 });
  });

  // ----------------------------------------------------------------- reads

  it('AC-19 AC-120 a read returns one column per linked run with its own provider/model and queued/running from started_at', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [agent] = await mkAgents(pg.handle.db, workspaceId, 1);
    const { multi, runs } = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr.id,
      status: 'partial',
      runs: [
        { agentId: agent!.id, status: 'done', provider: 'anthropic', model: 'claude-test', costUsd: 0.05, durationMs: 1200 },
        { agentId: agent!.id, status: 'failed', provider: 'anthropic', model: 'claude-test', error: 'boom' },
        { agentId: agent!.id, status: 'running', startedAt: new Date('2026-12-18T10:00:00Z') },
        { agentId: agent!.id, status: 'running', startedAt: null },
      ],
    });
    await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: agent!.id, runId: runs[0]!.id, findings: [{ title: 'A real finding' }] });
    const res = await getRun(app, multi.id);
    expect(res.statusCode).toBe(200);
    const cols: { run_id: string; status: string; provider: string; model: string; findings: { title: string }[] }[] = res.json().columns;
    const byRun = (i: number) => cols.find((c) => c.run_id === runs[i]!.id)!;
    // four runs, four columns
    expect(cols).toHaveLength(4);
    // provider and model come from the run's own row, not from the agent
    expect([byRun(0).provider, byRun(0).model]).toEqual(['anthropic', 'claude-test']);
    // a partial run still shows the findings of its done agent
    expect(byRun(0).findings.map((f) => f.title)).toEqual(['A real finding']);
    // statuses: done, failed, running (started), queued (running without started_at)
    expect([0, 1, 2, 3].map((i) => byRun(i).status)).toEqual(['done', 'failed', 'running', 'queued']);
  });

  it('AC-128 total_cost_usd sums every known cost whatever the status, or is null when none is known', async () => {
    const { app } = await appFor();
    const { pr: pr1 } = await createPr(pg.handle.db, workspaceId);
    const { pr: pr2 } = await createPr(pg.handle.db, workspaceId);
    const mixed = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr1.id,
      status: 'partial',
      runs: [
        { status: 'done', costUsd: 0.05 },
        { status: 'failed', costUsd: null },
        { status: 'cancelled', costUsd: null },
        { status: 'done', costUsd: 0.03 },
      ],
    });
    const none = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr2.id,
      status: 'failed',
      runs: [{ status: 'failed' }, { status: 'cancelled' }],
    });
    const a = (await getRun(app, mixed.multi.id)).json();
    // 0.05 + 0.03, the unknown costs are skipped
    expect(a.total_cost_usd).toBeCloseTo(0.08, 10);
    // two of four costs are known, so the cost is partial
    expect([a.cost_status, a.cost_known_count]).toEqual(['partial', 2]);
    const b = (await getRun(app, none.multi.id)).json();
    // nothing known → null (never 0)
    expect([b.total_cost_usd, b.cost_status, b.cost_known_count]).toEqual([null, 'unknown', 0]);
  });

  it('AC-129 elapsed_ms is completed_at minus ran_at, and null while running or when recovered', async () => {
    const { app } = await appFor();
    const ranAt = new Date('2026-12-18T10:00:00.000Z');
    const mk = async (status: 'running' | 'done' | 'failed', extra: { completedAt?: Date; recoveredAt?: Date } = {}) => {
      const { pr } = await createPr(pg.handle.db, workspaceId);
      return (await seedMulti(pg.handle.db, { workspaceId, prId: pr.id, status, ranAt, runs: [{ status }], ...extra })).multi.id;
    };
    const doneId = await mk('done', { completedAt: new Date('2026-12-18T10:01:30.500Z') });
    const runningId = await mk('running');
    const recoveredId = await mk('failed', { recoveredAt: new Date('2026-12-18T10:05:00.000Z') });
    // completed run: 90.5 s
    expect((await getRun(app, doneId)).json().elapsed_ms).toBe(90_500);
    // running run: unknown
    expect((await getRun(app, runningId)).json().elapsed_ms).toBeNull();
    // recovered run: unknown, completed_at stays null and recovered_at is reported
    const rec = (await getRun(app, recoveredId)).json();
    expect([rec.elapsed_ms, rec.completed_at]).toEqual([null, null]);
    expect(new Date(rec.recovered_at).toISOString()).toBe('2026-12-18T10:05:00.000Z');
  });

  it('AC-105 a run error holding a key-shaped token is returned redacted', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const { multi } = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr.id,
      status: 'failed',
      runs: [{ status: 'failed', error: 'Request failed: key sk-proj1234567890ABCDEFGHIJ was rejected' }],
    });
    const error: string = (await getRun(app, multi.id)).json().columns?.[0]?.error ?? '';
    // the token never leaves the server
    expect(error).not.toContain('sk-proj1234567890ABCDEFGHIJ');
    // it is replaced by the mask, the rest of the message stays
    expect(error).toContain('[REDACTED]');
    expect(error).toContain('Request failed');
  });

  it('AC-20 the PR history lists its runs newest first as summaries', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const { pr: other } = await createPr(pg.handle.db, workspaceId);
    const old = await seedMulti(pg.handle.db, { workspaceId, prId: pr.id, status: 'done', ranAt: new Date('2026-12-01T10:00:00Z'), completedAt: new Date('2026-12-01T10:01:00Z'), runs: [{ status: 'done', costUsd: 0.01 }] });
    const newest = await seedMulti(pg.handle.db, { workspaceId, prId: pr.id, status: 'failed', ranAt: new Date('2026-12-03T10:00:00Z'), completedAt: new Date('2026-12-03T10:01:00Z'), runs: [{ status: 'failed' }] });
    const middle = await seedMulti(pg.handle.db, { workspaceId, prId: pr.id, status: 'partial', ranAt: new Date('2026-12-02T10:00:00Z'), completedAt: new Date('2026-12-02T10:01:00Z'), runs: [{ status: 'done', costUsd: 0.02 }, { status: 'failed' }] });
    await seedMulti(pg.handle.db, { workspaceId, prId: other.id, status: 'done', completedAt: new Date(), runs: [{ status: 'done' }] });
    const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/multi-agent-runs` });
    expect(res.statusCode).toBe(200);
    const list = res.json();
    // ordered by ran_at descending, only this PR's runs
    expect(list.map((s: { id: string }) => s.id)).toEqual([newest.multi.id, middle.multi.id, old.multi.id]);
    // each item is a summary with the documented keys
    expect(Object.keys(list[1]).sort()).toEqual(['agent_count', 'cost_status', 'elapsed_ms', 'id', 'ran_at', 'status', 'total_cost_usd']);
    expect([list[1].status, list[1].agent_count, list[1].elapsed_ms, list[1].cost_status]).toEqual(['partial', 2, 60_000, 'partial']);
  });

  it('AC-21 a run or PR of another workspace, or an unknown id, gets 404 on the read routes', async () => {
    const { app } = await appFor();
    const foreign = await createWorkspace(pg.handle.db);
    const { pr: foreignPr } = await createPr(pg.handle.db, foreign.id);
    const { multi } = await seedMulti(pg.handle.db, { workspaceId: foreign.id, prId: foreignPr.id, status: 'done', completedAt: new Date(), runs: [{ status: 'done' }] });
    // a run of another workspace is invisible
    expect((await getRun(app, multi.id)).statusCode).toBe(404);
    // an unknown run
    expect((await getRun(app, uuidOf(777))).statusCode).toBe(404);
    // the history of another workspace's PR
    expect((await app.inject({ method: 'GET', url: `/pulls/${foreignPr.id}/multi-agent-runs` })).statusCode).toBe(404);
    // the history of an unknown PR
    expect((await app.inject({ method: 'GET', url: `/pulls/${uuidOf(778)}/multi-agent-runs` })).statusCode).toBe(404);
  });

  it('AC-35 grouping keeps every original finding, with its fields, in its own column, and changes no row', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a1, a2] = await mkAgents(pg.handle.db, workspaceId, 2);
    const { multi, runs } = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr.id,
      status: 'done',
      completedAt: new Date(),
      runs: [
        { agentId: a1!.id, status: 'done' },
        { agentId: a2!.id, status: 'done' },
      ],
    });
    const accepted = new Date('2026-12-18T09:00:00Z');
    const r1 = await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: a1!.id, runId: runs[0]!.id, findings: [{ severity: 'CRITICAL', category: 'security', startLine: 10, endLine: 12, confidence: 0.95, suggestion: 'Move it to env', acceptedAt: accepted }] });
    const r2 = await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: a2!.id, runId: runs[1]!.id, findings: [{ severity: 'WARNING', category: 'bug', startLine: 11, endLine: 12, confidence: 0.6 }] });
    const countFindings = async () => (await pg.handle.db.select({ n: count() }).from(t.findings))[0]!.n;
    const before = await countFindings();
    const body = (await getRun(app, multi.id)).json();
    // both findings sit in one group (same place, same title) ...
    expect(body.groups).toHaveLength(1);
    expect(body.groups[0].takes.flatMap((x: { finding_ids: string[] }) => x.finding_ids).sort()).toEqual([r1.findings[0]!.id, r2.findings[0]!.id].sort());
    // ... and still live in their own columns with all their fields
    const col1 = body.columns.find((c: { run_id: string }) => c.run_id === runs[0]!.id);
    const col2 = body.columns.find((c: { run_id: string }) => c.run_id === runs[1]!.id);
    expect(col1.findings).toHaveLength(1);
    expect(col1.findings[0]).toMatchObject({ id: r1.findings[0]!.id, severity: 'CRITICAL', confidence: 0.95, suggestion: 'Move it to env' });
    expect(new Date(col1.findings[0].accepted_at).toISOString()).toBe(accepted.toISOString());
    expect(col2.findings.map((f: { id: string }) => f.id)).toEqual([r2.findings[0]!.id]);
    // reading changed nothing
    expect(await countFindings()).toBe(before);
  });

  it('AC-36 every finding of a run resolves to its agent, agent run and multi-agent run in one query', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a1, a2] = await mkAgents(pg.handle.db, workspaceId, 2);
    const { multi, runs } = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr.id,
      status: 'done',
      completedAt: new Date(),
      runs: [
        { agentId: a1!.id, status: 'done' },
        { agentId: a2!.id, status: 'done' },
      ],
    });
    const r1 = await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: a1!.id, runId: runs[0]!.id, findings: [{ title: 'one' }, { title: 'two', startLine: 50, endLine: 51 }] });
    const r2 = await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: a2!.id, runId: runs[1]!.id, findings: [{ title: 'three' }] });

    // a repository handle whose queries are counted
    const queries: string[] = [];
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const postgres = (await import('postgres')).default;
    const client = postgres(pg.url, { max: 1 });
    const counting = drizzle(client, { schema: t, logger: { logQuery: (q: string) => queries.push(q) } });
    try {
      const repo = new ReviewRepository(counting as never) as unknown as {
        findingsForMultiRun(workspaceId: string, multiAgentRunId: string): Promise<Record<string, unknown>[]>;
      };
      // the repository exposes the attribution query
      expect(typeof repo.findingsForMultiRun).toBe('function');
      queries.length = 0;
      const rows = await repo.findingsForMultiRun(workspaceId, multi.id);
      // one query resolves the whole attribution
      expect(queries).toHaveLength(1);
      // three findings, each row carries its finding, agent, agent run and multi-agent run ids
      expect(rows).toHaveLength(3);
      const want = [
        { f: r1.findings[0]!.id, agent: a1!.id, run: runs[0]!.id },
        { f: r1.findings[1]!.id, agent: a1!.id, run: runs[0]!.id },
        { f: r2.findings[0]!.id, agent: a2!.id, run: runs[1]!.id },
      ];
      for (const w of want) {
        const row = rows.find((r) => Object.values(r).includes(w.f))!;
        expect(Object.values(row)).toEqual(expect.arrayContaining([w.f, w.agent, w.run, multi.id]));
      }
    } finally {
      await client.end({ timeout: 5 });
    }
    // the service exposes the same attribution with the documented keys
    const svc = new ReviewService(app.container) as unknown as {
      findingAttribution(ws: string, id: string): Promise<{ finding_id: string; agent_id: string | null; run_id: string; multi_agent_run_id: string }[]>;
    };
    expect(typeof svc.findingAttribution).toBe('function');
    const attribution = await svc.findingAttribution(workspaceId, multi.id);
    expect(attribution.find((x) => x.finding_id === r2.findings[0]!.id)).toEqual({
      finding_id: r2.findings[0]!.id,
      agent_id: a2!.id,
      run_id: runs[1]!.id,
      multi_agent_run_id: multi.id,
    });
  });

  it('AC-87 after the agents are deleted the results keep distinct columns and takes, labelled from the trace snapshot', async () => {
    const { app } = await appFor();
    const { pr } = await createPr(pg.handle.db, workspaceId);
    const [a1, a2, a3] = await mkAgents(pg.handle.db, workspaceId, 3);
    const { multi, runs } = await seedMulti(pg.handle.db, {
      workspaceId,
      prId: pr.id,
      status: 'done',
      completedAt: new Date(),
      runs: [
        { agentId: a1!.id, status: 'done' },
        { agentId: a2!.id, status: 'done' },
        { agentId: a3!.id, status: 'done' },
      ],
    });
    for (const [i, name] of [[0, 'Snapshot One'], [1, 'Snapshot Two']] as const) {
      await pg.handle.db.insert(t.runTraces).values({ runId: runs[i]!.id, trace: { config: { agent: name, version: '1', provider: 'openai', model: 'gpt-4.1', pr: 1, source: 'local' } } });
    }
    for (const [i, a] of [a1!, a2!, a3!].entries()) await seedReview(pg.handle.db, { workspaceId, prId: pr.id, agentId: a.id, runId: runs[i]!.id, findings: [{}] });
    await pg.handle.db.delete(t.agents).where(sql`${t.agents.id} in (${a1!.id}, ${a2!.id}, ${a3!.id})`);
    const body = (await getRun(app, multi.id)).json();
    const col = (i: number) => body.columns.find((c: { run_id: string }) => c.run_id === runs[i]!.id);
    // three distinct columns, keyed by run id; the agent link is gone
    expect(body.columns).toHaveLength(3);
    expect([col(0).agent_id, col(1).agent_id, col(2).agent_id]).toEqual([null, null, null]);
    // labelled by the name stored in each run's trace
    expect([col(0).agent_name, col(1).agent_name]).toEqual(['Snapshot One', 'Snapshot Two']);
    // no trace and no agent → no name (the client shows runs.column.deletedAgent)
    expect(col(2).agent_name).toBeNull();
    // the group has one take per run, distinct by run_id
    expect(body.groups[0].takes.map((x: { run_id: string }) => x.run_id).sort()).toEqual(runs.map((r) => r.id).sort());
    expect(body.groups[0].takes.find((x: { run_id: string }) => x.run_id === runs[0]!.id).agent_name).toBe('Snapshot One');
  });
});
