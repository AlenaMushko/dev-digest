import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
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
import { ExternalServiceError } from '../src/platform/errors.js';
import { TimeoutError } from '../src/platform/resilience.js';
import type { RepoIntel, OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

/**
 * Onboarding generator, generation flow over a real Postgres: one bounded model
 * call, skeleton fallback, tour/attempt group rule, snapshot shas, deadline.
 * Spec: specs/onboarding-generator/spec.md (AC-12, 20, 22, 24, 25, 30, 31, 34, 58, 65).
 * Local LLMProvider fake only; no network.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;
if (!hasDocker) {
  // eslint-disable-next-line no-console
  console.warn('[onboarding-generate] Docker not available — skipping integration tests.');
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

// ---------- log capture (pino writes to fd 1/2) ----------
/* eslint-disable @typescript-eslint/no-explicit-any */
function captureLogs() {
  const lines: string[] = [];
  const push = (c: unknown) => lines.push(typeof c === 'string' ? c : Buffer.from(c as Uint8Array).toString('utf8'));
  const fsAny = fs as any;
  const origWriteSync = fsAny.writeSync;
  const origWrite = fsAny.write;
  fsAny.writeSync = (fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd === 1 || fd === 2) push(data);
    return origWriteSync.call(fs, fd, data, ...rest);
  };
  fsAny.write = (fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd === 1 || fd === 2) push(data);
    return origWrite.call(fs, fd, data, ...rest);
  };
  const outW = process.stdout.write.bind(process.stdout);
  const errW = process.stderr.write.bind(process.stderr);
  (process.stdout as any).write = (c: unknown, ...r: unknown[]) => (push(c), (outW as any)(c, ...r));
  (process.stderr as any).write = (c: unknown, ...r: unknown[]) => (push(c), (errW as any)(c, ...r));
  return {
    lines,
    stop() {
      fsAny.writeSync = origWriteSync;
      fsAny.write = origWrite;
      (process.stdout as any).write = outW;
      (process.stderr as any).write = errW;
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------- fixtures ----------
function goodOutput(statement = 'Source code lives under src.') {
  return {
    statements: [{ type: 'structure', text: statement, evidence: ['dir:src'] }],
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

/** Local provider fake: scripted answers/failures, records every request. */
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
    const parsed = req.schema.safeParse(data);
    if (!parsed.success) {
      throw new ExternalServiceError('Fake structured output failed schema validation', { raw: JSON.stringify(data) });
    }
    return {
      data: parsed.data,
      model: req.model,
      tokensIn: 1200,
      tokensOut: 300,
      costUsd: 0.002,
      raw: JSON.stringify(data),
      attempts: 1,
    };
  }
}
const schemaFailure = async () => {
  throw new ExternalServiceError('Fake structured output failed schema validation', { raw: '{not json' });
};
const providerFailure = async () => {
  throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
};
const timeoutFailure = async () => {
  throw new TimeoutError(90_000);
};

d('onboarding generation (integration)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let appFallback: FastifyInstance;
  let appNoKey: FastifyInstance;
  let workspaceId: string;
  let repoId: string;
  let cloneDir: string;
  let emptyDir: string;
  let snapshot: OnboardingSnapshot;
  let indexShaNow: string;
  const head = { value: 'sha-A' };
  const fault = { snapshot: false };
  const llm = new FakeLLM();
  const llmFallback = new FakeLLM();
  let logs: ReturnType<typeof captureLogs>;

  const repoIntel = {
    getOnboardingSnapshot: async () => {
      if (fault.snapshot) throw new Error('boom /srv/clones/acme/secret-path');
      return structuredClone(snapshot);
    },
    getIndexState: async (id: string) => ({
      repoId: id,
      status: snapshot.indexStatus === 'none' ? 'degraded' : snapshot.indexStatus,
      filesIndexed: snapshot.filesIndexed,
      filesSkipped: 0,
      durationMs: 1,
      lastIndexedSha: indexShaNow,
      indexerVersion: 1,
      updatedAt: new Date(),
    }),
    getIndexCoverage: async () => snapshot.coverage,
  } as unknown as RepoIntel;
  const setIndexSha = (sha: string | null) => {
    snapshot.indexSha = sha;
    indexShaNow = sha ?? '';
  };

  class TestGit extends MockGitClient {
    override clonePathFor(): string {
      return cloneDir;
    }
    override async currentHead(): Promise<string> {
      return head.value;
    }
  }

  const db = () => pg.handle.db;
  async function makeApp(over: Partial<ContainerOverrides> = {}): Promise<FastifyInstance> {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'info' } as NodeJS.ProcessEnv);
    return buildApp({
      config,
      db: db(),
      overrides: {
        git: new TestGit({ head: 'unused' }),
        github: new MockGitHubClient(),
        repoIntel,
        tokenizer: { count: (s: string) => Math.ceil(s.length / 4) },
        secrets: { get: async () => undefined },
        llm: { openrouter: llm, openai: llm, anthropic: llm },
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
  /** POST (after skipping the cooldown) and wait for the terminal state. */
  async function generate(a = app, id = repoId): Promise<OnboardingState> {
    await db().execute(
      sql`update onboarding set requested_at = now() - interval '120 seconds' where repo_id = ${id}`,
    );
    const res = await post(id, a);
    expect(res.statusCode).toBe(202);
    return waitTerminal(id, a);
  }
  const rowOf = async (rid = repoId) =>
    (await db().select().from(t.onboarding).where(eq(t.onboarding.repoId, rid)))[0];
  const jobsOf = async () => (await db().select().from(t.jobs)).filter((j) => j.kind === 'onboarding-generate');
  const setClone = (path: string | null) =>
    db().update(t.repos).set({ clonePath: path }).where(eq(t.repos.id, repoId));
  const sectionsOf = (s: OnboardingState) => s.tour!.json.sections;

  function expectSkeleton(state: OnboardingState, code: string) {
    expect(state.latest_generation).toMatchObject({ status: 'failed', error: code });
    expect(state.tour).not.toBeNull();
    expect(state.tour!.coverage.llm).toBe('failed');
    const [arch, crit, run, read, tasks] = sectionsOf(state);
    expect(arch.kind).toBe('architecture');
    if (arch.kind === 'architecture') {
      expect(arch.body_md.length).toBeGreaterThan(0);
      expect(arch.diagram).toContain('n0["');
    }
    expect(crit.status).toBe('degraded');
    if (crit.kind === 'critical_paths') {
      expect(crit.items.length).toBeGreaterThan(0);
      expect(crit.items.every((i) => i.explanation === null)).toBe(true);
    }
    if (run.kind === 'run_locally') {
      expect(run.steps.length).toBeGreaterThan(0);
      expect(run.steps.every((s) => s.comment === null)).toBe(true);
    }
    expect(read.status).toBe('degraded');
    expect(tasks.status).toBe('unavailable');
    if (tasks.kind === 'first_tasks') expect(tasks.items).toEqual([]);
  }

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [repo] = await db().select({ id: t.repos.id }).from(t.repos).where(eq(t.repos.workspaceId, workspaceId));
    repoId = repo!.id;
    cloneDir = await mkdtemp(join(tmpdir(), 'onb-gen-'));
    emptyDir = await mkdtemp(join(tmpdir(), 'onb-empty-'));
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
    logs = captureLogs();
    app = await makeApp();
    // Only an OpenAI provider is available: the onboarding default (openrouter) falls back to it.
    appFallback = await makeApp({ llm: { openai: llmFallback } });
    // No provider key anywhere: ConfigError.
    appNoKey = await makeApp({ llm: {} });
  });
  afterAll(async () => {
    logs?.stop();
    await app?.close();
    await appFallback?.close();
    await appNoKey?.close();
    await pg?.stop();
    for (const dir of [cloneDir, emptyDir]) if (dir) await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db().execute(sql`delete from onboarding`);
    await db().execute(sql`delete from jobs where kind = 'onboarding-generate'`);
    await setClone(cloneDir);
    snapshot = defaultSnapshot();
    indexShaNow = 'sha-A';
    head.value = 'sha-A';
    fault.snapshot = false;
    llm.calls = [];
    llm.behavior = async () => goodOutput();
    llmFallback.calls = [];
    llmFallback.behavior = async () => goodOutput();
    logs.lines.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ------------------------------------------------------------------ AC-12 / EC-6
  it('AC-12 makes exactly ONE completeStructured call with maxRetries 0, maxTokens 6000, timeoutMs 90000', async () => {
    const state = await generate();
    expect(state.latest_generation?.status).toBe('succeeded');
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]).toMatchObject({ maxRetries: 0, maxTokens: 6000, timeoutMs: 90000 });
    expect(llm.calls[0]!.model).toBe('deepseek/deepseek-v4-flash');
    expect(state.tour!.coverage.llm).toBe('ok');
    expect(state.tour!.json.sections.map((s) => s.kind)).toEqual([
      'architecture',
      'critical_paths',
      'run_locally',
      'reading_path',
      'first_tasks',
    ]);
  });

  it('EC-6 (AC-12) invalid model output is not re-prompted: one call, skeleton, error llm_schema', async () => {
    llm.behavior = async () => ({ not: 'the schema' });
    const state = await generate();
    expect(llm.calls).toHaveLength(1);
    expectSkeleton(state, 'llm_schema');
  });

  it('AC-15 (plan T8) candidate ids offered in the prompt round-trip: echoing them yields stored explanations', async () => {
    const userText = (req: StructuredRequest<unknown>) =>
      req.messages
        .filter((m) => (m as { role: string }).role === 'user')
        .map((m) => String((m as { content: unknown }).content))
        .join('\n');
    llm.behavior = async (req) => {
      const text = userText(req);
      const cId = text.match(/\bc\d+\b/)?.[0];
      const rId = text.match(/\br\d+\b/)?.[0];
      return {
        ...goodOutput(),
        critical_explanations: cId ? [{ id: cId, text: 'ECHOED_CRITICAL_EXPLANATION' }] : [],
        reading_explanations: rId ? [{ id: rId, text: 'ECHOED_READING_EXPLANATION' }] : [],
      };
    };
    const state = await generate();
    expect(state.latest_generation?.status).toBe('succeeded');
    const text = userText(llm.calls[0]!);
    expect(text).toMatch(/\bc\d+\b/);
    expect(text).toMatch(/\br\d+\b/);
    const [, crit, , read] = sectionsOf(state);
    if (crit.kind !== 'critical_paths' || read.kind !== 'reading_path') throw new Error('unexpected sections');
    expect(crit.items.filter((i) => i.explanation === 'ECHOED_CRITICAL_EXPLANATION')).toHaveLength(1);
    expect(read.items.filter((i) => i.explanation === 'ECHOED_READING_EXPLANATION')).toHaveLength(1);
  });

  // ------------------------------------------------------------------ AC-22
  it.each([
    ['schema failure', 'llm_schema', schemaFailure],
    ['provider error', 'llm_error', providerFailure],
    ['timeout error', 'llm_timeout', timeoutFailure],
  ] as const)('AC-22 a %s builds the deterministic skeleton with error %s', async (_n, code, behavior) => {
    llm.behavior = behavior;
    const state = await generate();
    expect(llm.calls).toHaveLength(1);
    expectSkeleton(state, code);
  });

  it('AC-22 the skeleton is deterministic: two failed generations store the same tour json', async () => {
    llm.behavior = providerFailure;
    const first = await generate();
    expect(first.latest_generation?.status).toBe('failed');
    const second = await generate();
    expect(second.tour!.json).toEqual(first.tour!.json);
  });

  it('EC-19 (AC-22) with no LLM key no request is made: skeleton with error no_llm_key and null tokens', async () => {
    const state = await generate(appNoKey);
    expectSkeleton(state, 'no_llm_key');
    expect(llm.calls).toHaveLength(0);
    expect(llmFallback.calls).toHaveLength(0);
    expect(state.latest_generation?.tokens_in).toBeNull();
    expect(state.latest_generation?.tokens_out).toBeNull();
  });

  it('AC-63 input still over the budget after all shedding: no LLM request, skeleton with error input_too_large, null tokens', async () => {
    const appBig = await makeApp({ tokenizer: { count: (x: string) => x.length * 50 } });
    try {
      const state = await generate(appBig);
      expectSkeleton(state, 'input_too_large');
      expect(llm.calls).toHaveLength(0);
      expect(state.latest_generation?.tokens_in).toBeNull();
      expect(state.latest_generation?.tokens_out).toBeNull();
      const again = await generate(appBig);
      expect(again.tour!.json).toEqual(state.tour!.json); // deterministic skeleton
    } finally {
      await appBig.close();
    }
  });

  // ------------------------------------------------------------------ AC-20
  it.each(['partial', 'degraded', 'failed'] as const)(
    'AC-20 index status %s makes critical paths, reading path and tasks unavailable (index_<status>); architecture and run steps come from manifests',
    async (status) => {
      snapshot = { ...defaultSnapshot(), indexStatus: status, files: [], edges: [], facts: [] };
      const state = await generate();
      expect(state.latest_generation?.status).toBe('succeeded');
      const [arch, crit, run, read, tasks] = sectionsOf(state);
      for (const s of [crit, read, tasks]) {
        expect(s.status).toBe('unavailable');
        expect(s.reason).toBe(`index_${status}`);
      }
      if (crit.kind === 'critical_paths') expect(crit.items).toEqual([]);
      expect(arch.status).not.toBe('unavailable');
      expect(run.status).not.toBe('unavailable');
      if (run.kind === 'run_locally') expect(run.steps.map((s) => s.command)).toContain('pnpm install');
      expect(state.tour!.coverage.index_status).toBe(status);
    },
  );

  it('AC-20 with the index flag off the rank sections are unavailable with reason flag_off', async () => {
    snapshot = { ...defaultSnapshot(), flagOn: false, indexStatus: 'none', indexSha: null, files: [], edges: [], facts: [] };
    indexShaNow = '';
    const state = await generate();
    const [, crit, , read, tasks] = sectionsOf(state);
    for (const s of [crit, read, tasks]) {
      expect(s.status).toBe('unavailable');
      expect(s.reason).toBe('flag_off');
    }
  });

  it.each([
    [0, true],
    [5, false],
    [null, null],
  ] as const)('AC-20 full index with bounded=%s sets index_complete=%s and keeps rank sections ok', async (bounded, complete) => {
    snapshot.coverage = { hotnessAvailable: false, totalCandidates: null, bounded, skippedTooLarge: null };
    const state = await generate();
    expect(state.tour!.coverage.index_complete).toBe(complete);
    expect(state.tour!.coverage.index_bounded).toBe(bounded);
    const [, crit, , read] = sectionsOf(state);
    expect(crit.status).toBe('ok');
    expect(read.status).toBe('ok');
  });

  it('EC-15 (AC-20) an index that is not built yet gives a facts-only tour that becomes stale once the index lands', async () => {
    snapshot = { ...defaultSnapshot(), indexStatus: 'none', indexSha: null, files: [], edges: [], facts: [] };
    indexShaNow = '';
    const state = await generate();
    expect(state.latest_generation?.status).toBe('succeeded');
    expect(state.tour!.index_sha).toBeNull();
    expect(state.stale).toBe(false);
    indexShaNow = 'sha-1'; // the index lands
    expect((await stateOf()).stale).toBe(true);
  });

  // ------------------------------------------------------------------ AC-24
  it('AC-24 no manifest and no full index: no model request, failed/no_facts, no tour written', async () => {
    await setClone(emptyDir);
    snapshot = { ...defaultSnapshot(), indexStatus: 'none', indexSha: null, files: [], edges: [], facts: [] };
    indexShaNow = '';
    const state = await generate();
    expect(llm.calls).toHaveLength(0);
    expect(state.latest_generation).toMatchObject({ status: 'failed', error: 'no_facts' });
    expect(state.tour).toBeNull();
    expect((await rowOf())?.json).toBeNull();
  });

  it('EC-27 (AC-24) an empty clone with no index leaves a stored tour untouched', async () => {
    const good = await generate();
    expect(good.tour).not.toBeNull();
    await setClone(emptyDir);
    snapshot = { ...defaultSnapshot(), indexStatus: 'none', indexSha: null, files: [], edges: [], facts: [] };
    indexShaNow = '';
    const callsBefore = llm.calls.length;
    const state = await generate();
    expect(llm.calls.length).toBe(callsBefore);
    expect(state.latest_generation).toMatchObject({ status: 'failed', error: 'no_facts' });
    expect(state.tour).toEqual(good.tour);
  });

  // ------------------------------------------------------------------ AC-25
  it('EC-21 (AC-25) a failed regeneration after a good tour keeps the whole tour group and only writes the attempt group', async () => {
    const good = await generate();
    expect(good.latest_generation?.status).toBe('succeeded');
    llm.behavior = providerFailure;
    const bad = await generate();
    expect(bad.latest_generation).toMatchObject({ status: 'failed', error: 'llm_error' });
    expect(bad.latest_generation?.generation_id).not.toBe(good.latest_generation?.generation_id);
    expect(bad.tour).toEqual(good.tour); // json, generated_at, shas, model, tokens, coverage
    expect(bad.tour!.coverage.llm).toBe('ok');
  });

  it('AC-25 a successful regeneration replaces the tour group', async () => {
    const first = await generate();
    llm.behavior = async () => goodOutput('Second run statement about src.');
    const second = await generate();
    expect(second.latest_generation?.status).toBe('succeeded');
    expect(second.tour!.generated_at > first.tour!.generated_at).toBe(true);
    expect(second.tour!.json).not.toEqual(first.tour!.json);
  });

  it('AC-25 a stored skeleton (coverage.llm = failed) is replaced by the next attempt even when it fails again', async () => {
    llm.behavior = providerFailure;
    const first = await generate();
    expect(first.tour).not.toBeNull(); // (b) no tour exists: the skeleton is written
    llm.behavior = timeoutFailure;
    const second = await generate();
    expect(second.latest_generation).toMatchObject({ status: 'failed', error: 'llm_timeout' });
    expect(second.tour!.generated_at > first.tour!.generated_at).toBe(true); // (c) written again
  });

  // ------------------------------------------------------------------ AC-30
  it('AC-30 stale is true when the tour index_sha differs from the repo lastIndexedSha, false otherwise', async () => {
    const state = await generate();
    expect(state.tour!.index_sha).toBe('sha-A');
    expect(state.stale).toBe(false);
    indexShaNow = 'sha-B';
    expect((await stateOf()).stale).toBe(true);
  });

  it('AC-30 a tour recorded with coverage.snapshot = changed is stale', async () => {
    llm.behavior = async () => {
      head.value = 'sha-moved';
      return goodOutput();
    };
    const state = await generate();
    expect(state.tour!.coverage.snapshot).toBe('changed');
    expect(state.stale).toBe(true);
  });

  // ------------------------------------------------------------------ AC-31
  it('AC-31 an injected exception ends the generation failed with a short code, one job attempt, no stack or repo text', async () => {
    fault.snapshot = true; // repoIntel.getOnboardingSnapshot throws outside the model call (plan T18 swallows currentHead errors)
    const state = await generate();
    expect(state.latest_generation?.status).toBe('failed');
    const code = state.latest_generation?.error as string;
    expect(code).toMatch(/^[a-z_]+$/);
    const row = await rowOf();
    expect(row?.error).toBe(code);
    const text = JSON.stringify(state) + JSON.stringify(row);
    expect(text).not.toMatch(/boom|secret-path|\bat\s.+\(.+:\d+:\d+\)/);
    // The onboarding row turns terminal inside the job handler; JobRunner writes
    // attempts/status only after the handler returns, so wait for the job row.
    await until(async () => (await jobsOf())[0]?.status === 'done');
    const jobs = await jobsOf();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.attempts).toBe(1);
    expect(jobs[0]!.status).toBe('done');
    expect(llm.calls).toHaveLength(0);
  });

  // ------------------------------------------------------------------ AC-34
  it('AC-34 a successful attempt stores status, finished_at, model and token counts', async () => {
    const state = await generate();
    expect(state.latest_generation).toMatchObject({
      status: 'succeeded',
      error: null,
      model: 'deepseek/deepseek-v4-flash',
      tokens_in: 1200,
      tokens_out: 300,
    });
    expect(state.latest_generation?.started_at).not.toBeNull();
    expect(state.latest_generation?.finished_at).not.toBeNull();
    expect(state.tour).toMatchObject({ model: 'deepseek/deepseek-v4-flash', tokens_in: 1200, tokens_out: 300 });
  });

  it('EC-20 (AC-34) the actual model after the provider fallback is stored', async () => {
    const state = await generate(appFallback);
    expect(llm.calls).toHaveLength(0);
    expect(llmFallback.calls).toHaveLength(1);
    expect(llmFallback.calls[0]!.model).toBe('gpt-4.1');
    expect(state.latest_generation?.model).toBe('gpt-4.1');
    expect(state.tour?.model).toBe('gpt-4.1');
  });

  it('AC-34 the estimated USD of the generation is logged without file text or model output', async () => {
    llmFallback.behavior = async () => goodOutput('MODELOUT_MARKER_31 statement.');
    const state = await generate(appFallback);
    const gen = state.latest_generation!.generation_id;
    await sleep(100);
    const all = logs.lines.join('');
    expect(all).toContain(gen);
    expect(all).toMatch(/"[A-Za-z_]*usd[A-Za-z_]*":\s*[0-9.]+/i);
    expect(all).not.toContain('MODELOUT_MARKER_31');
  });

  // ------------------------------------------------------------------ AC-58
  it('AC-58 records index_sha and head_sha at start; head differing from the index sets head_matches_index=false', async () => {
    head.value = 'head-B';
    const state = await generate();
    expect(state.tour!.coverage).toMatchObject({
      index_sha: 'sha-A',
      head_sha: 'head-B',
      head_matches_index: false,
      snapshot: 'consistent',
    });
    expect(state.tour).toMatchObject({ index_sha: 'sha-A', head_sha: 'head-B' });
  });

  it('AC-58 head equal to the index gives head_matches_index=true and a consistent snapshot', async () => {
    const state = await generate();
    expect(state.tour!.coverage).toMatchObject({ head_matches_index: true, snapshot: 'consistent' });
    expect(state.stale).toBe(false);
  });

  it('EC-18 (AC-58) a resync during the run (index sha moves) still commits with snapshot=changed and stale=true', async () => {
    llm.behavior = async () => {
      indexShaNow = 'sha-NEW';
      return goodOutput();
    };
    const state = await generate();
    expect(state.latest_generation?.status).toBe('succeeded');
    expect(state.tour!.coverage.snapshot).toBe('changed');
    expect(state.stale).toBe(true);
  });

  // ------------------------------------------------------------------ AC-65
  // EC-34 (repeated provider 5xx) is the same observable behaviour as the AC-22 'provider error' case above
  // (one call, llm_error). The <=4 request bound is adapter-level (retries live in the provider), not testable here.

  it('AC-65 a hanging model call fails llm_timeout at the 90 s deadline with the skeleton', async () => {
    // Fake only setTimeout/clearTimeout so the 90 s deadline fires instantly; Date and I/O stay real
    // (the `until` polling uses the captured real setTimeout).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const gate = deferred<unknown>();
    llm.behavior = () => gate.promise;
    const res = await post();
    expect(res.statusCode).toBe(202);
    await until(() => llm.calls.length === 1);
    await vi.advanceTimersByTimeAsync(91_000);
    const state = await waitTerminal();
    expectSkeleton(state, 'llm_timeout');
    gate.resolve(goodOutput());
  });

  it('EC-4 (AC-65) a model answer arriving after the timeout is discarded by the compare-and-set', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const gate = deferred<unknown>();
    llm.behavior = () => gate.promise;
    const res = await post();
    expect(res.statusCode).toBe(202);
    await until(() => llm.calls.length === 1);
    await vi.advanceTimersByTimeAsync(91_000);
    const timedOut = await waitTerminal();
    expect(timedOut.latest_generation).toMatchObject({ status: 'failed', error: 'llm_timeout' });

    gate.resolve(goodOutput('Late answer that must not be stored.'));
    await until(async () => (await jobsOf())[0]?.status === 'done');
    await sleep(200);
    const after = (await stateOf());
    expect(after.latest_generation).toMatchObject({ status: 'failed', error: 'llm_timeout' });
    expect(after.tour).toEqual(timedOut.tour);
    expect(JSON.stringify(after)).not.toContain('Late answer');
  });

  // ------------------------------------------------------------------ EC-28
  it('EC-28 (AC-49) deleting the repo cascades its onboarding row and the API then answers 404', async () => {
    const [r2] = await db()
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'to-delete', fullName: 'acme/to-delete', clonePath: cloneDir })
      .returning({ id: t.repos.id });
    const id = r2!.id;
    const state = await generate(app, id);
    expect(state.latest_generation?.status).toBe('succeeded');
    expect(await rowOf(id)).toBeDefined();
    await db().delete(t.repos).where(eq(t.repos.id, id));
    expect(await rowOf(id)).toBeUndefined();
    expect((await get(id)).statusCode).toBe(404);
  });
});
