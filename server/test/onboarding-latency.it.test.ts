import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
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
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import type { RepoIntel, OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

/**
 * NFR-1 latency benchmark (integration lane). Reference fixture: an indexed repo
 * with 5,000 files, 20 workspace packages and 40 manifests, warm DB, a 0 ms mock
 * LLM, 2 warm-ups then 20 measured runs.
 *   - deterministic phase (POST accepted -> model request ready) p95 <= 5 s
 *   - handler total (started_at -> finished_at, DB clock) p95 <= 7 s
 * Tagged with AC-20 (rank sections built from a full 5k-file index) for red_check.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;
if (!hasDocker) {
  // eslint-disable-next-line no-console
  console.warn('[onboarding-latency] Docker not available — skipping integration tests.');
}

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms));
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1]!;

const EMPTY_OUTPUT = {
  statements: [],
  critical_explanations: [],
  reading_explanations: [],
  step_comments: [],
  tasks: [],
  diagram_labels: [],
};

class ZeroLatencyLLM implements LLMProvider {
  readonly id = 'openrouter' as const;
  requestReadyAt: number[] = [];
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
    this.requestReadyAt.push(performance.now());
    return {
      data: req.schema.parse(EMPTY_OUTPUT),
      model: req.model,
      tokensIn: 1000,
      tokensOut: 100,
      costUsd: 0.001,
      raw: '{}',
      attempts: 1,
    };
  }
}

function bigSnapshot(): OnboardingSnapshot {
  const files: OnboardingSnapshot['files'] = [];
  const edges: OnboardingSnapshot['edges'] = [];
  for (let p = 0; p < 20; p++) {
    for (let f = 0; f < 250; f++) {
      files.push({ path: `packages/pkg${String(p).padStart(2, '0')}/src/f${f}.ts`, pagerank: 1 / (1 + p * 250 + f), hotness: 0 });
      if (f > 0) edges.push({ from: `packages/pkg${String(p).padStart(2, '0')}/src/f${f}.ts`, to: `packages/pkg${String(p).padStart(2, '0')}/src/f${f - 1}.ts` });
    }
  }
  return {
    flagOn: true,
    indexStatus: 'full',
    indexReason: null,
    indexSha: 'sha-A',
    filesIndexed: files.length, // 5,000
    coverage: { hotnessAvailable: false, totalCandidates: 5000, bounded: 0, skippedTooLarge: 0 },
    files,
    edges,
    facts: files.slice(0, 40).map((f) => ({ path: f.path, endpoints: [`GET /${f.path.split('/')[1]}`], crons: [] })),
  };
}

d('onboarding latency NFR-1 (integration benchmark)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let repoId: string;
  let cloneDir: string;
  const snapshot = bigSnapshot();
  const llm = new ZeroLatencyLLM();

  const repoIntel = {
    getOnboardingSnapshot: async () => structuredClone(snapshot),
    getIndexState: async (id: string) => ({
      repoId: id,
      status: 'full',
      filesIndexed: 5000,
      filesSkipped: 0,
      durationMs: 1,
      lastIndexedSha: 'sha-A',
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
      return 'sha-A';
    }
  }

  const db = () => pg.handle.db;

  beforeAll(async () => {
    pg = await startPg();
    const { workspaceId } = await seed(db());
    const [repo] = await db().select({ id: t.repos.id }).from(t.repos).where(eq(t.repos.workspaceId, workspaceId));
    repoId = repo!.id;
    await db().update(t.repos).set({ clonePath: '/placeholder' }).where(eq(t.repos.id, repoId));

    // 40 manifests: 20 root allowlisted files + 20 workspace package.json files.
    cloneDir = await mkdtemp(join(tmpdir(), 'onb-lat-'));
    const root: Record<string, string> = {
      'package.json': JSON.stringify({
        name: 'mono',
        packageManager: 'pnpm@9.0.0',
        workspaces: ['packages/*'],
        scripts: { dev: 'tsx watch', build: 'tsc', test: 'vitest run', lint: 'eslint .' },
        dependencies: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`dep-${i}`, '1.0.0'])),
      }),
      'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
      'lerna.json': '{"version":"1.0.0"}',
      'turbo.json': '{"pipeline":{}}',
      'nx.json': '{}',
      'tsconfig.json': '{"compilerOptions":{}}',
      Makefile: 'build:\n\ttsc\ntest:\n\tvitest\n',
      justfile: 'build:\n  tsc\n',
      Dockerfile: 'FROM node:22\n',
      'docker-compose.yml': 'services:\n  api:\n    image: x\n  db:\n    image: y\n',
      'docker-compose.yaml': 'services:\n  api:\n    image: x\n',
      'compose.yml': 'services:\n  api:\n    image: x\n',
      'compose.yaml': 'services:\n  api:\n    image: x\n',
      '.env.example': Array.from({ length: 30 }, (_, i) => `VAR_${i}=value${i}`).join('\n'),
      '.nvmrc': '22\n',
      '.node-version': '22\n',
      '.tool-versions': 'nodejs 22\n',
      'README.md': '# mono\n' + 'prose line\n'.repeat(500),
      'pyproject.toml': '[project]\nname = "x"\n',
      'go.mod': 'module x\n',
    };
    for (let p = 0; p < 20; p++) {
      root[`packages/pkg${String(p).padStart(2, '0')}/package.json`] = JSON.stringify({
        name: `@mono/pkg${p}`,
        scripts: { build: 'tsc' },
      });
    }
    for (const [rel, text] of Object.entries(root)) {
      await mkdir(join(cloneDir, rel, '..'), { recursive: true });
      await writeFile(join(cloneDir, rel), text);
    }
    await db().update(t.repos).set({ clonePath: cloneDir }).where(eq(t.repos.id, repoId));

    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: db(),
      overrides: {
        git: new TestGit({ head: 'unused' }),
        github: new MockGitHubClient(),
        llm: { openrouter: llm, openai: llm, anthropic: llm },
        repoIntel,
        tokenizer: { count: (s: string) => Math.ceil(s.length / 4) },
        secrets: { get: async () => undefined },
      },
    });
  });
  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  async function oneRun(): Promise<{ deterministicMs: number; handlerMs: number; state: OnboardingState }> {
    await db().execute(sql`update onboarding set requested_at = now() - interval '120 seconds'`);
    const before = llm.requestReadyAt.length;
    const t0 = performance.now();
    const res = await app.inject({ method: 'POST', url: `/repos/${repoId}/onboarding` });
    expect(res.statusCode).toBe(202);
    let state: OnboardingState | undefined;
    for (let i = 0; i < 2000; i++) {
      const g = await app.inject({ method: 'GET', url: `/repos/${repoId}/onboarding` });
      state = OnboardingState.parse(g.json());
      const s = state.latest_generation?.status;
      if (s === 'succeeded' || s === 'failed') break;
      await sleep(10);
    }
    const lg = state!.latest_generation!;
    expect(lg.status).toBe('succeeded');
    expect(llm.requestReadyAt.length).toBe(before + 1);
    return {
      deterministicMs: llm.requestReadyAt[before]! - t0,
      handlerMs: new Date(lg.finished_at!).getTime() - new Date(lg.started_at!).getTime(),
      state: state!,
    };
  }

  it('AC-20 (NFR-1) 5k-file / 20-package / 40-manifest fixture: deterministic phase p95 <= 5 s and handler total p95 <= 7 s over 20 runs', async () => {
    for (let i = 0; i < 2; i++) await oneRun(); // warm-ups
    const det: number[] = [];
    const total: number[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await oneRun();
      det.push(r.deterministicMs);
      total.push(r.handlerMs);
    }
    // Sanity that the fixture really exercised the bounds (not a trivial skeleton).
    const last = (await app.inject({ method: 'GET', url: `/repos/${repoId}/onboarding` })).json();
    const cov = OnboardingState.parse(last).tour!.coverage;
    expect(cov.index_status).toBe('full');
    expect(cov.files_indexed).toBe(5000);
    expect(cov.manifests_read.length).toBe(40);
    expect(cov.packages_included).toBe(20);

    expect(p95(det)).toBeLessThanOrEqual(5000);
    expect(p95(total)).toBeLessThanOrEqual(7000);
  });
});
