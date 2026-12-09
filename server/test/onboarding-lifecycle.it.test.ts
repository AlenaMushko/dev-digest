import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  OnboardingState,
  type CompletionRequest,
  type CompletionResult,
  type LLMProvider,
  type ModelInfo,
  type StructuredRequest,
  type StructuredResult,
} from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import type { ContainerOverrides } from '../src/platform/container.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import type { RepoIntel, OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

/**
 * Onboarding generator, lifecycle over a real Postgres: claim / single-flight /
 * cooldown / lease / compare-and-set / boot reaper / enqueue failure / ownership.
 * Spec: specs/onboarding-generator/spec.md (AC-26..AC-33, AC-49, AC-56, AC-57).
 * No network, no paid LLM: a local LLMProvider fake, real temp-dir clone.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;
if (!hasDocker) {
  // eslint-disable-next-line no-console
  console.warn('[onboarding-lifecycle] Docker not available — skipping integration tests.');
}

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(20);
  }
  throw new Error('until(): condition not met in time');
}
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// ---------- fixtures ----------
function goodOutput() {
  return {
    statements: [{ type: 'structure', text: 'Source code lives under src.', evidence: ['dir:src'] }],
    critical_explanations: [{ id: 'c0', text: 'Registers the HTTP routes.' }],
    reading_explanations: [{ id: 'r0', text: 'Start here to see the server boot.' }],
    step_comments: [{ id: 'step:install', text: 'Install dependencies' }],
    tasks: [
      {
        title: 'Read the server entry',
        description: 'Start at the server entry and follow its imports.',
        kind: 'read',
        evidence: ['file:src/server.ts'],
      },
    ],
    diagram_labels: [],
  };
}

function defaultSnapshot(): OnboardingSnapshot {
  const files = [
    ['src/server.ts', 0.3],
    ['src/api/routes.ts', 0.25],
    ['src/api/orders.ts', 0.2],
    ['src/db/client.ts', 0.15],
    ['src/lib/util.ts', 0.1],
  ] as const;
  return {
    flagOn: true,
    indexStatus: 'full',
    indexReason: null,
    indexSha: 'sha-A',
    filesIndexed: files.length,
    coverage: { hotnessAvailable: false, totalCandidates: 5, bounded: 0, skippedTooLarge: 0 },
    files: files.map(([path, pagerank]) => ({ path, pagerank, hotness: 0 })),
    edges: [
      { from: 'src/server.ts', to: 'src/api/routes.ts' },
      { from: 'src/api/routes.ts', to: 'src/api/orders.ts' },
      { from: 'src/api/orders.ts', to: 'src/db/client.ts' },
    ],
    facts: [{ path: 'src/api/routes.ts', endpoints: ['GET /orders'], crons: [] }],
  };
}

/** A local provider fake: scripted answers, records every request. */
class FakeLLM implements LLMProvider {
  readonly id = 'openrouter' as const;
  calls: StructuredRequest<unknown>[] = [];
  behavior: (req: StructuredRequest<unknown>, n: number) => Promise<unknown> = async () => goodOutput();
  async listModels(): Promise<ModelInfo[]> {
    return [];
  }
  async complete(_req: CompletionRequest): Promise<CompletionResult> {
    throw new Error('unexpected complete()');
  }
  async embed(): Promise<number[][]> {
    return [];
  }
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls.push(req as StructuredRequest<unknown>);
    const data = await this.behavior(req as StructuredRequest<unknown>, this.calls.length);
    return {
      data: req.schema.parse(data),
      model: req.model,
      tokensIn: 1200,
      tokensOut: 300,
      costUsd: 0.002,
      raw: JSON.stringify(data),
      attempts: 1,
    };
  }
}

d('onboarding lifecycle (integration)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let repoId: string;
  let cloneDir: string;
  let snapshot: OnboardingSnapshot;
  const llm = new FakeLLM();

  const repoIntel = {
    getOnboardingSnapshot: async () => structuredClone(snapshot),
    getIndexState: async (id: string) => ({
      repoId: id,
      status: snapshot.indexStatus === 'none' ? 'degraded' : snapshot.indexStatus,
      filesIndexed: snapshot.filesIndexed,
      filesSkipped: 0,
      durationMs: 1,
      lastIndexedSha: snapshot.indexSha ?? '',
      indexerVersion: 1,
      updatedAt: new Date(),
    }),
    getIndexCoverage: async () => snapshot.coverage,
  } as unknown as RepoIntel;

  class TestGit extends MockGitClient {
    override clonePathFor(): string {
      return cloneDir;
    }
    override async currentHead(): Promise<string> {
      return 'head0001';
    }
  }

  const db = () => pg.handle.db;
  async function makeApp(over: Partial<ContainerOverrides> = {}): Promise<FastifyInstance> {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);
    return buildApp({
      config,
      db: db(),
      overrides: {
        git: new TestGit({ head: 'head0001' }),
        github: new MockGitHubClient(),
        llm: { openrouter: llm, openai: llm, anthropic: llm },
        repoIntel,
        tokenizer: { count: (s: string) => Math.ceil(s.length / 4) },
        ...over,
      },
    });
  }

  const post = (id = repoId, a = app) => a.inject({ method: 'POST', url: `/repos/${id}/onboarding` });
  const get = (id = repoId, a = app) => a.inject({ method: 'GET', url: `/repos/${id}/onboarding` });
  async function stateOf(): Promise<OnboardingState> {
    const r = await get();
    expect(r.statusCode).toBe(200);
    return OnboardingState.parse(r.json());
  }
  async function waitTerminal(id = repoId, a = app): Promise<OnboardingState> {
    let last: OnboardingState | undefined;
    await until(async () => {
      const res = await get(id, a);
      if (res.statusCode !== 200) return false;
      last = res.json();
      return last?.latest_generation?.status === 'succeeded' || last?.latest_generation?.status === 'failed';
    });
    return last!;
  }

  const ago = (s: number | null) =>
    s === null ? sql`null` : sql`now() - make_interval(secs => ${s}::double precision)`;
  async function putRow(
    rid: string,
    r: {
      status: 'queued' | 'running' | 'succeeded' | 'failed';
      requestedAgo: number;
      startedAgo?: number | null;
      finishedAgo?: number | null;
      error?: string | null;
      gen?: string;
    },
  ): Promise<string> {
    const gen = r.gen ?? randomUUID();
    await db().execute(sql`
      insert into onboarding (repo_id, status, generation_id, requested_at, started_at, finished_at, error)
      values (${rid}, ${r.status}, ${gen}, ${ago(r.requestedAgo)}, ${ago(r.startedAgo ?? null)},
              ${ago(r.finishedAgo ?? null)}, ${r.error ?? null})
      on conflict (repo_id) do update set status = excluded.status, generation_id = excluded.generation_id,
        requested_at = excluded.requested_at, started_at = excluded.started_at,
        finished_at = excluded.finished_at, error = excluded.error`);
    return gen;
  }
  const rowOf = async (rid = repoId) =>
    (await db().select().from(t.onboarding).where(eq(t.onboarding.repoId, rid)))[0];
  const jobsOf = async () =>
    (await db().select().from(t.jobs)).filter((j) => j.kind === 'onboarding-generate');
  const setClone = (path: string | null, rid = repoId) =>
    db().update(t.repos).set({ clonePath: path }).where(eq(t.repos.id, rid));

  async function extraRepo(name: string, wsId = workspaceId): Promise<string> {
    const [r] = await db()
      .insert(t.repos)
      .values({ workspaceId: wsId, owner: 'acme', name, fullName: `acme/${name}`, clonePath: cloneDir })
      .returning({ id: t.repos.id });
    return r!.id;
  }

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [repo] = await db().select({ id: t.repos.id }).from(t.repos).where(eq(t.repos.workspaceId, workspaceId));
    repoId = repo!.id;
    cloneDir = await mkdtemp(join(tmpdir(), 'onb-life-'));
    await writeFile(
      join(cloneDir, 'package.json'),
      JSON.stringify({
        name: 'payments-api',
        packageManager: 'pnpm@9.0.0',
        scripts: { dev: 'tsx watch src/server.ts', build: 'tsc', test: 'vitest run' },
        dependencies: { fastify: '^5.0.0' },
      }),
    );
    await writeFile(join(cloneDir, 'README.md'), '# payments-api\n\nPayments service.\n');
    app = await makeApp();
  });
  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db().execute(sql`delete from onboarding`);
    await db().execute(sql`delete from jobs where kind = 'onboarding-generate'`);
    await setClone(cloneDir);
    snapshot = defaultSnapshot();
    llm.calls = [];
    llm.behavior = async () => goodOutput();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ------------------------------------------------------------------ AC-26
  it('AC-26 POST claims one generation, enqueues exactly one job {repoId, generationId} and answers 202', async () => {
    const gate = deferred();
    llm.behavior = async () => {
      await gate.promise;
      return goodOutput();
    };
    const res = await post();
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.generation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.status).toBe('queued');

    const row = await rowOf();
    expect(row?.generationId).toBe(body.generation_id);
    expect(row?.requestedAt).toBeInstanceOf(Date);
    const jobs = await jobsOf();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ repoId, generationId: body.generation_id });

    gate.resolve();
    const done = await waitTerminal();
    expect(done.latest_generation?.generation_id).toBe(body.generation_id);
    expect(done.latest_generation?.status).toBe('succeeded');
  });

  // ------------------------------------------------------------------ AC-27 / EC-1
  it('EC-1 (AC-27) two concurrent POSTs yield exactly one claim, one job and the same generation_id', async () => {
    const gate = deferred();
    llm.behavior = async () => {
      await gate.promise;
      return goodOutput();
    };
    const [a, b] = await Promise.all([post(), post()]);
    expect(a.statusCode).toBe(202);
    expect(b.statusCode).toBe(202);
    expect(a.json().generation_id).toBe(b.json().generation_id);
    expect(await jobsOf()).toHaveLength(1);
    gate.resolve();
    await waitTerminal();
    expect(llm.calls).toHaveLength(1);
  });

  it.each([
    ['queued', 299, null],
    ['running', 200, 149],
  ] as const)(
    'AC-27 an active %s generation (lease not expired) is returned by POST: nothing claimed, nothing enqueued',
    async (status, requestedAgo, startedAgo) => {
      const gen = await putRow(repoId, { status, requestedAgo, startedAgo });
      const res = await post();
      expect(res.statusCode).toBe(202);
      expect(res.json().generation_id).toBe(gen);
      expect((await rowOf())?.generationId).toBe(gen);
      expect(await jobsOf()).toHaveLength(0);
      expect(llm.calls).toHaveLength(0);
    },
  );

  it.each([
    ['queued', 301, null],
    ['running', 400, 151],
  ] as const)(
    'AC-56 POST takes over an expired %s lease by overwriting the dead generation (AC-27)',
    async (status, requestedAgo, startedAgo) => {
      const dead = await putRow(repoId, { status, requestedAgo, startedAgo });
      const res = await post();
      expect(res.statusCode).toBe(202);
      const fresh = res.json().generation_id as string;
      expect(fresh).not.toBe(dead);
      expect(await jobsOf()).toHaveLength(1);
      const done = await waitTerminal();
      expect(done.latest_generation?.generation_id).toBe(fresh);
      expect(done.latest_generation?.status).toBe('succeeded');
    },
  );

  // ------------------------------------------------------------------ AC-28
  it('AC-28 POST inside the 60 s cooldown answers 429 onboarding_cooldown with retry_after_seconds and claims nothing', async () => {
    const gen = await putRow(repoId, {
      status: 'failed',
      error: 'llm_error',
      requestedAgo: 10,
      startedAgo: 9,
      finishedAgo: 5,
    });
    const res = await post();
    expect(res.statusCode).toBe(429);
    const err = res.json().error;
    expect(err.code).toBe('onboarding_cooldown');
    expect(Number.isInteger(err.details.retry_after_seconds)).toBe(true);
    expect(err.details.retry_after_seconds).toBeGreaterThan(0);
    expect(err.details.retry_after_seconds).toBeLessThanOrEqual(60);
    expect((await rowOf())?.generationId).toBe(gen);
    expect(await jobsOf()).toHaveLength(0);

    const state = (await stateOf());
    expect(state.cooldown_retry_after_seconds).toBeGreaterThan(0);
    expect(state.cooldown_retry_after_seconds).toBeLessThanOrEqual(60);
  });

  it('AC-28 POST after the cooldown elapsed claims a new generation (no cooldown at 61 s)', async () => {
    const old = await putRow(repoId, {
      status: 'failed',
      error: 'llm_error',
      requestedAgo: 61,
      startedAgo: 60,
      finishedAgo: 55,
    });
    expect((await stateOf()).cooldown_retry_after_seconds).toBeNull();
    const res = await post();
    expect(res.statusCode).toBe(202);
    expect(res.json().generation_id).not.toBe(old);
    await waitTerminal();
  });

  it('EC-3 (AC-28) after a restart mid-generation the boot reaper persists interrupted and a new POST is allowed with no cooldown', async () => {
    const dead = await putRow(repoId, { status: 'running', requestedAgo: 5, startedAgo: 4 });
    const app2 = await makeApp(); // boot reaper runs inside buildApp
    try {
      const row = await rowOf();
      expect(row?.status).toBe('failed');
      expect(row?.error).toBe('interrupted');
      const res = await post(repoId, app2);
      expect(res.statusCode).toBe(202);
      expect(res.json().generation_id).not.toBe(dead);
      await waitTerminal(repoId, app2);
    } finally {
      await app2.close();
    }
  });

  // ------------------------------------------------------------------ AC-29
  it('AC-29 POST for a repo without a clone answers 422 repo_not_cloned and writes nothing', async () => {
    await setClone(null);
    const res = await post();
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('repo_not_cloned');
    expect(await rowOf()).toBeUndefined();
    expect(await jobsOf()).toHaveLength(0);
  });

  // ------------------------------------------------------------------ AC-30
  it('AC-30 GET with no row answers both objects null (state "never") and a contract-valid body', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(OnboardingState.parse(res.json())).toEqual({
      tour: null,
      latest_generation: null,
      stale: false,
      cooldown_retry_after_seconds: null,
    });
  });

  it('AC-30 GET reports a queued row with no tour as tour null and the attempt group filled', async () => {
    const gen = await putRow(repoId, { status: 'queued', requestedAgo: 5 });
    const res = await get();
    expect(res.statusCode).toBe(200);
    const state = OnboardingState.parse(res.json());
    expect(state.tour).toBeNull();
    expect(state.stale).toBe(false);
    expect(state.latest_generation).toMatchObject({
      generation_id: gen,
      status: 'queued',
      error: null,
      started_at: null,
      finished_at: null,
      model: null,
      tokens_in: null,
      tokens_out: null,
      coverage: null,
    });
  });

  // ------------------------------------------------------------------ AC-32
  it.each([
    ['lease expired via started_at only', sql`update onboarding set started_at = now() - interval '151 seconds'`],
    [
      'realistic: requested_at 160 s ago, started_at 151 s ago',
      sql`update onboarding set requested_at = now() - interval '160 seconds', started_at = now() - interval '151 seconds'`,
    ],
  ] as const)('AC-32 a late terminal write from a superseded handler is discarded (EC-5: only the newest generation_id writes), %s', async (_name, expire) => {
    const gateA = deferred();
    const gateB = deferred();
    llm.behavior = async (_r, n) => {
      await (n === 1 ? gateA : gateB).promise;
      return goodOutput();
    };
    const resA = await post();
    expect(resA.statusCode).toBe(202);
    const a = resA.json().generation_id as string;
    await until(() => llm.calls.length === 1); // handler A is inside the model call

    // A's lease expires, a new POST takes over.
    await db().execute(expire);
    const resB = await post();
    expect(resB.statusCode).toBe(202);
    const b = resB.json().generation_id as string;
    expect(b).not.toBe(a);
    await until(() => llm.calls.length === 2);

    gateA.resolve();
    await until(async () => {
      const job = (await jobsOf()).find((j) => (j.payload as { generationId?: string }).generationId === a);
      return job?.status === 'done' || job?.status === 'failed';
    });
    const row = await rowOf();
    expect(row?.generationId).toBe(b);
    expect(row?.status).toBe('running');
    expect(row?.json).toBeNull();

    gateB.resolve();
    const done = await waitTerminal();
    expect(done.latest_generation?.generation_id).toBe(b);
    expect(done.latest_generation?.status).toBe('succeeded');
  });

  it('EC-33 (AC-32) when the queue is saturated past the lease, the old job starts after the takeover and exits without a model call', async () => {
    const hold = deferred();
    app.container.jobs.register('test-blocker', async () => {
      await hold.promise;
    });
    const blockers = [0, 1, 2].map(() => app.container.jobs.enqueue(workspaceId, 'test-blocker', {}));
    await Promise.all(blockers);

    const resA = await post();
    expect(resA.statusCode).toBe(202);
    const a = resA.json().generation_id as string;
    await db().execute(sql`update onboarding set requested_at = now() - interval '301 seconds'`);
    const resB = await post();
    expect(resB.statusCode).toBe(202);
    const b = resB.json().generation_id as string;
    expect(b).not.toBe(a);

    hold.resolve(); // queue drains: A's stale job runs first, then B's
    const done = await waitTerminal();
    expect(done.latest_generation?.generation_id).toBe(b);
    expect(done.latest_generation?.status).toBe('succeeded');
    expect(llm.calls).toHaveLength(1); // only B made the model call
    const jobA = (await jobsOf()).find((j) => (j.payload as { generationId?: string }).generationId === a);
    expect(jobA?.status).toBe('done'); // exited cleanly, did not throw
  });

  // ------------------------------------------------------------------ AC-33
  it.each([
    ['running', 200, 151],
    ['queued', 301, null],
  ] as const)(
    'AC-33 GET reports an expired %s lease as failed/interrupted without writing it',
    async (status, requestedAgo, startedAgo) => {
      const gen = await putRow(repoId, { status, requestedAgo, startedAgo });
      const res = await get();
      expect(res.statusCode).toBe(200);
      const state = OnboardingState.parse(res.json());
      expect(state.latest_generation).toMatchObject({ generation_id: gen, status: 'failed', error: 'interrupted' });
      expect(state.cooldown_retry_after_seconds).toBeNull();
      const row = await rowOf();
      expect(row?.status).toBe(status); // derived only, nothing persisted
      expect(row?.error).toBeNull();
    },
  );

  it('AC-33 GET keeps an unexpired running lease (149 s) as running', async () => {
    await putRow(repoId, { status: 'running', requestedAgo: 200, startedAgo: 149 });
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(OnboardingState.parse(res.json()).latest_generation?.status).toBe('running');
  });

  // ------------------------------------------------------------------ AC-49
  it('AC-49 GET and POST answer 404 for another workspace\'s repo and for an unknown id, and write nothing', async () => {
    expect((await get()).statusCode).toBe(200); // control: the route exists for an own repo
    const [otherWs] = await db().insert(t.workspaces).values({ name: 'other-ws' }).returning({ id: t.workspaces.id });
    const foreign = await extraRepo('foreign-repo', otherWs!.id);
    const unknown = randomUUID();

    for (const id of [foreign, unknown]) {
      const g = await get(id);
      expect(g.statusCode).toBe(404);
      const p = await post(id);
      expect(p.statusCode).toBe(404);
    }
    expect(await rowOf(foreign)).toBeUndefined();
    expect(await jobsOf()).toHaveLength(0);
    expect(llm.calls).toHaveLength(0);
  });

  // ------------------------------------------------------------------ AC-56
  it('AC-56 on boot every queued or running generation becomes failed/interrupted; finished rows and their tour are untouched', async () => {
    const r2 = await extraRepo('reaper-two');
    const r3 = await extraRepo('reaper-three');
    await putRow(repoId, { status: 'queued', requestedAgo: 10 });
    await putRow(r2, { status: 'running', requestedAgo: 20, startedAgo: 15 });
    await putRow(r3, { status: 'succeeded', requestedAgo: 400, startedAgo: 399, finishedAgo: 390 });
    await db().execute(
      sql`update onboarding set json = '{"marker":1}'::jsonb, tour_model = 'm-1' where repo_id = ${r3}`,
    );

    const app2 = await makeApp();
    try {
      for (const rid of [repoId, r2]) {
        const row = await rowOf(rid);
        expect(row?.status).toBe('failed');
        expect(row?.error).toBe('interrupted');
        expect(row?.finishedAt).toBeInstanceOf(Date);
      }
      const kept = await rowOf(r3);
      expect(kept?.status).toBe('succeeded');
      expect(kept?.error).toBeNull();
      expect(kept?.json).toEqual({ marker: 1 });
      expect(kept?.tourModel).toBe('m-1');
    } finally {
      await app2.close();
    }
  });

  it('EC-31 (AC-56) a crash between claim and enqueue leaves a queued row that the expired lease recovers', async () => {
    const dead = await putRow(repoId, { status: 'queued', requestedAgo: 301 }); // claimed, never enqueued
    const state = (await stateOf());
    expect(state.latest_generation).toMatchObject({ generation_id: dead, status: 'failed', error: 'interrupted' });
    const res = await post();
    expect(res.statusCode).toBe(202);
    expect(res.json().generation_id).not.toBe(dead);
    expect(await jobsOf()).toHaveLength(1);
    expect((await waitTerminal()).latest_generation?.status).toBe('succeeded');
  });

  it('EC-2 (AC-27) with the queue saturated the generation stays queued (no started_at) until a slot frees', async () => {
    const hold = deferred();
    app.container.jobs.register('test-blocker', async () => {
      await hold.promise;
    });
    await Promise.all([0, 1, 2].map(() => app.container.jobs.enqueue(workspaceId, 'test-blocker', {})));
    const res = await post();
    expect(res.statusCode).toBe(202);
    await sleep(300);
    const mid = (await stateOf());
    expect(mid.latest_generation?.status).toBe('queued');
    expect(mid.latest_generation?.started_at).toBeNull();
    expect(llm.calls).toHaveLength(0);
    hold.resolve();
    expect((await waitTerminal()).latest_generation?.status).toBe('succeeded');
  });

  // ------------------------------------------------------------------ AC-57
  it('AC-57 when jobs.enqueue throws after the claim POST answers 503 onboarding_enqueue_failed and the generation is failed/enqueue_failed', async () => {
    vi.spyOn(app.container.jobs, 'enqueue').mockRejectedValueOnce(new Error('queue exploded'));
    const res = await post();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('onboarding_enqueue_failed');
    const row = await rowOf();
    expect(row?.status).toBe('failed');
    expect(row?.error).toBe('enqueue_failed');
    expect(row?.generationId).toBeTruthy();
    expect(await jobsOf()).toHaveLength(0);
  });

  it('EC-32 (AC-57) an enqueue failure applies no cooldown: GET shows no cooldown and the next POST is accepted at once', async () => {
    vi.spyOn(app.container.jobs, 'enqueue').mockRejectedValueOnce(new Error('queue exploded'));
    expect((await post()).statusCode).toBe(503);
    const failedGen = (await rowOf())?.generationId;
    const state = (await stateOf());
    expect(state.latest_generation).toMatchObject({ status: 'failed', error: 'enqueue_failed' });
    expect(state.cooldown_retry_after_seconds).toBeNull();
    const retry = await post();
    expect(retry.statusCode).toBe(202);
    expect(retry.json().generation_id).not.toBe(failedGen);
    expect((await waitTerminal()).latest_generation?.status).toBe('succeeded');
  });
});
