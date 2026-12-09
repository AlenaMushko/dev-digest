import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import { mkdir, mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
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
import { MockGitClient, MockGitHubClient, MockLLMProvider } from '../src/adapters/mocks.js';
import type { RepoIntel, OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

/**
 * Onboarding system diagram over a real Postgres and a real temp clone.
 * Spec: specs/onboarding-generator/system-diagram/spec.md
 * (AC-13, AC-16, AC-17, AC-18, AC-21, AC-22, EC-14, EC-16, EC-17, EC-18, EC-19).
 * MockLLMProvider with a schema-valid fixture; a local failing LLMProvider for the error path.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;
if (!hasDocker) {
  // eslint-disable-next-line no-console
  console.warn('[onboarding-system-diagram] Docker not available — skipping integration tests.');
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

const HOSTILE_LABEL = 'x"]; click n0 call alert(1)';

/** Schema-valid model output whose diagram labels try to inject into the Mermaid source. */
const modelOutput = {
  statements: [{ type: 'structure', text: 'Backend and front end live in separate folders.', evidence: ['dir:backend'] }],
  critical_explanations: [{ id: 'c0', text: 'Boots the API.' }],
  reading_explanations: [{ id: 'r0', text: 'Start here.' }],
  step_comments: [],
  tasks: [],
  diagram_labels: [
    { index: 0, label: HOSTILE_LABEL },
    { index: 1, label: 'Hostile second label' },
  ],
};

function snapshot(files: [string, number][], over: Partial<OnboardingSnapshot> = {}): OnboardingSnapshot {
  return {
    flagOn: true,
    indexStatus: 'full',
    indexReason: null,
    indexSha: 'sha-A',
    filesIndexed: files.length,
    coverage: { hotnessAvailable: false, totalCandidates: files.length, bounded: 0, skippedTooLarge: 0 },
    files: files.map(([path, pagerank]) => ({ path, pagerank, hotness: 0 })),
    edges: [],
    facts: [],
    ...over,
  };
}
const COOKBOOK_FILES: [string, number][] = [
  ['backend/src/main.ts', 0.4],
  ['backend/src/app.service.ts', 0.3],
  ['fe/src/App.tsx', 0.3],
];

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'x', dependencies: deps });
const COOKBOOK_COMPOSE = [
  'services:',
  '  app:',
  '    build: ./backend',
  '    depends_on:',
  '      - db',
  '  web:',
  '    build:',
  '      context: ./fe',
  '  db:',
  '    image: postgres:16',
  '',
].join('\n');

class FailingLLM implements LLMProvider {
  readonly id = 'openrouter' as const;
  calls = 0;
  async listModels(): Promise<ModelInfo[]> {
    return [];
  }
  async complete(_req: CompletionRequest): Promise<CompletionResult> {
    throw new Error('unexpected complete()');
  }
  async embed(): Promise<number[][]> {
    return [];
  }
  async completeStructured<T>(_req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls += 1;
    throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
  }
}

d('onboarding system diagram (integration)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let appFailing: FastifyInstance;
  let appNoKey: FastifyInstance;
  let repoId: string;
  let cloneDir: string;
  let snap: OnboardingSnapshot;
  let logs: ReturnType<typeof captureLogs>;
  const toRemove: string[] = [];
  const mock = new MockLLMProvider('openai', { structured: modelOutput });
  const failing = new FailingLLM();

  const repoIntel = {
    getOnboardingSnapshot: async () => structuredClone(snap),
    getIndexState: async (id: string) => ({
      repoId: id,
      status: 'full',
      filesIndexed: snap.filesIndexed,
      filesSkipped: 0,
      durationMs: 1,
      lastIndexedSha: snap.indexSha ?? '',
      indexerVersion: 1,
      updatedAt: new Date(),
    }),
    getIndexCoverage: async () => snap.coverage,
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
        llm: { openrouter: mock, openai: mock, anthropic: mock },
        ...over,
      },
    });
  }

  async function makeClone(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'onb-sys-'));
    toRemove.push(dir);
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(join(dir, rel, '..'), { recursive: true });
      await writeFile(join(dir, rel), text);
    }
    return dir;
  }
  async function useClone(dir: string): Promise<void> {
    cloneDir = dir;
    await db().update(t.repos).set({ clonePath: dir }).where(eq(t.repos.id, repoId));
  }
  async function generate(a: FastifyInstance = app): Promise<OnboardingState> {
    await db().execute(sql`update onboarding set requested_at = now() - interval '120 seconds' where repo_id = ${repoId}`);
    const res = await a.inject({ method: 'POST', url: `/repos/${repoId}/onboarding` });
    expect(res.statusCode).toBe(202);
    let last: OnboardingState | undefined;
    await until(async () => {
      const r = await a.inject({ method: 'GET', url: `/repos/${repoId}/onboarding` });
      if (r.statusCode !== 200) return false;
      last = r.json();
      return last?.latest_generation?.status === 'succeeded' || last?.latest_generation?.status === 'failed';
    });
    return OnboardingState.parse(last);
  }
  const archOf = (s: OnboardingState) => {
    const a = s.tour!.json.sections[0]!;
    if (a.kind !== 'architecture') throw new Error('first section is not architecture');
    return a;
  };
  const promptOf = (): string => {
    const call = mock.calls.filter((c) => c.method === 'completeStructured').at(-1)!;
    const req = call.req as StructuredRequest<unknown>;
    return req.messages.map((m) => String((m as { content: unknown }).content)).join('\n');
  };

  beforeAll(async () => {
    pg = await startPg();
    const { workspaceId } = await seed(db());
    const [repo] = await db().select({ id: t.repos.id }).from(t.repos).where(eq(t.repos.workspaceId, workspaceId));
    repoId = repo!.id;
    logs = captureLogs();
    app = await makeApp();
    appFailing = await makeApp({ llm: { openrouter: failing, openai: failing, anthropic: failing } });
    appNoKey = await makeApp({ llm: {} });
  });
  afterAll(async () => {
    logs?.stop();
    await app?.close();
    await appFailing?.close();
    await appNoKey?.close();
    await pg?.stop();
    for (const dir of toRemove) await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db().execute(sql`delete from onboarding`);
    await db().execute(sql`delete from jobs where kind = 'onboarding-generate'`);
    snap = snapshot(COOKBOOK_FILES);
    mock.calls.length = 0;
    failing.calls = 0;
    logs.lines.length = 0;
  });

  const cookbookFiles = (): Record<string, string> => ({
    'docker-compose.yml': COOKBOOK_COMPOSE,
    '.env.example': 'AWS_S3_BUCKET=secretvalue\nSES_REGION=eu-west-1\nJWT_SECRET=abc\n',
    'backend/package.json': pkg({ '@nestjs/core': '^10.3.1', '@prisma/client': '^5.0.0' }),
    'fe/package.json': pkg({ react: '^18.2.0' }),
  });

  // ------------------------------------------------------------------ AC-17 / EC-16 / AC-21
  it('AC-17 (EC-16) a CookBook-shaped clone gets the system diagram; model diagram_labels are discarded and the request has no diagram-node block', async () => {
    await useClone(await makeClone(cookbookFiles()));
    const state = await generate();
    expect(state.latest_generation?.status).toBe('succeeded');
    const arch = archOf(state);
    expect(arch.diagram).not.toBeNull();
    expect(arch.diagram!.split('\n')[0]).toBe('flowchart LR');
    for (const needle of ['click', 'alert', 'Hostile second label', HOSTILE_LABEL]) {
      expect(arch.diagram).not.toContain(needle);
    }
    expect(arch.components).toBeDefined();
    expect(arch.components!.map((c) => c.name)).toEqual(['React', 'NestJS', 'JWT', 'PostgreSQL', 'AWS S3', 'AWS SES']);
    expect(mock.calls.filter((c) => c.method === 'completeStructured')).toHaveLength(1);
    expect(promptOf()).not.toContain('DIAGRAM NODES');
  });

  it('AC-21 components[i].index equals the node id nI of the same component in the diagram', async () => {
    await useClone(await makeClone(cookbookFiles()));
    const arch = archOf(await generate());
    const lines = arch.diagram!.split('\n').map((l) => l.trim());
    expect(arch.components).toBeDefined();
    expect(arch.components!.length).toBeGreaterThan(1);
    for (const c of arch.components!) {
      const label = c.version === null ? c.name : `${c.name} ${c.version}`;
      expect(lines).toContain(`n${c.index}["${label}"]`);
    }
    expect(lines).toContain('n1 -->|Prisma| n3');
  });

  it('AC-16 (AC-21) with fewer than 2 components and 1 edge the directory diagram is used, there are no components, and the request keeps the node block', async () => {
    snap = snapshot([['src/server.ts', 0.6], ['src/db/client.ts', 0.4]], { edges: [{ from: 'src/server.ts', to: 'src/db/client.ts' }] });
    await useClone(await makeClone({ 'package.json': pkg({ fastify: '^5.0.0' }) }));
    const arch = archOf(await generate());
    expect(arch.diagram).toContain('flowchart TD');
    expect(arch.diagram).toContain('n0["');
    expect(arch.components).toBeUndefined();
    expect(promptOf()).toContain('DIAGRAM NODES');
  });

  it('EC-19 (AC-16) a non-JS repo (compose nginx + postgres, no server) has no edge: directory diagram, no components', async () => {
    await useClone(await makeClone({ 'docker-compose.yml': 'services:\n  gw:\n    image: nginx\n  db:\n    image: postgres:16\n' }));
    const arch = archOf(await generate());
    expect(arch.components).toBeUndefined();
    expect(arch.diagram === null || arch.diagram.startsWith('flowchart TD')).toBe(true);
  });

  // ------------------------------------------------------------------ AC-18 / EC-17
  it('AC-18 (EC-17) when the LLM request fails the skeleton carries the same system diagram and components as a successful generation', async () => {
    await useClone(await makeClone(cookbookFiles()));
    const ok = archOf(await generate());
    await db().execute(sql`delete from onboarding`);
    const failed = await generate(appFailing);
    expect(failed.latest_generation?.status).toBe('failed');
    expect(failing.calls).toBe(1);
    const skel = archOf(failed);
    expect(skel.diagram).toBe(ok.diagram);
    expect(skel.components).toEqual(ok.components);
  });

  it('AC-18 (EC-17) with no LLM key (ConfigError) the skeleton carries the same system diagram and components', async () => {
    await useClone(await makeClone(cookbookFiles()));
    const ok = archOf(await generate());
    await db().execute(sql`delete from onboarding`);
    const noKey = await generate(appNoKey);
    expect(noKey.latest_generation).toMatchObject({ status: 'failed', error: 'no_llm_key' });
    const skel = archOf(noKey);
    expect(skel.diagram).toBe(ok.diagram);
    expect(skel.components).toEqual(ok.components);
  });

  it('EC-18 (AC-12, AC-16) an index that is not full with no ranked files still builds components from manifests read through the compose build contexts', async () => {
    snap = snapshot([], { indexStatus: 'none', indexSha: null, filesIndexed: 0, edges: [], facts: [] });
    await useClone(await makeClone(cookbookFiles()));
    const state = await generate();
    const arch = archOf(state);
    expect(arch.components).toBeDefined();
    expect(arch.components!.map((c) => c.name)).toEqual(expect.arrayContaining(['React', 'NestJS', 'PostgreSQL']));
    expect(state.tour!.coverage.manifests_read).toEqual(expect.arrayContaining(['backend/package.json', 'fe/package.json']));
  });

  // ------------------------------------------------------------------ AC-13 / EC-14
  it('AC-13 (EC-14) hostile contexts are never read; an oversized and a symlinked package.json are skipped with their reason; a missing one is not_found; successful reads <= 40', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'onb-sys-out-'));
    toRemove.push(outside);
    await writeFile(join(outside, 'package.json'), pkg({ react: '^18.0.0' }));
    const dir = await makeClone({
      'docker-compose.yml': [
        'services:',
        '  a:',
        '    build: ../outside',
        '  b:',
        '    build: /etc',
        '  c:',
        '    build: ./backend',
        '  d:',
        '    build: ./fe',
        '  e:',
        '    build: ./ghost',
        '  f:',
        '    build: ./ok',
        '',
      ].join('\n'),
      'backend/package.json': JSON.stringify({ name: 'big', dependencies: { express: '^4.0.0' }, pad: 'x'.repeat(40 * 1024) }),
      'ok/package.json': pkg({ react: '^18.0.0' }),
    });
    await mkdir(join(dir, 'fe'), { recursive: true });
    await symlink(join(outside, 'package.json'), join(dir, 'fe', 'package.json'));
    await useClone(dir);
    const state = await generate();
    const cov = state.tour!.coverage;
    const skipped = new Map(cov.manifests_skipped.map((s) => [s.path, s.reason]));
    expect(skipped.get('backend/package.json')).toBe('too_large');
    expect(skipped.has('fe/package.json')).toBe(true);
    expect(skipped.get('ghost/package.json')).toBe('not_found');
    expect(cov.manifests_read).toContain('ok/package.json');
    expect(cov.manifests_read).not.toContain('backend/package.json');
    expect(cov.manifests_read).not.toContain('fe/package.json');
    expect(cov.manifests_read.length).toBeLessThanOrEqual(40);
    for (const p of [...cov.manifests_read, ...cov.manifests_skipped.map((s) => s.path)]) {
      expect(p.includes('..') || p.startsWith('/')).toBe(false);
    }
  });

  // ------------------------------------------------------------------ AC-22
  it('AC-22 captured server logs carry no component name, version, evidence id or env name of the fixture', async () => {
    await useClone(await makeClone(cookbookFiles()));
    const state = await generate();
    expect(archOf(state).components).toBeDefined();
    expect(archOf(state).components!.length).toBeGreaterThan(1);
    const all = logs.lines.join('');
    for (const needle of ['NestJS', 'PostgreSQL', 'AWS S3', 'AWS SES', 'Prisma', 'React', 'AWS_S3_BUCKET', 'SES_REGION', 'JWT_SECRET', 'service:db', 'manifest:fe/package.json']) {
      expect(all).not.toContain(needle);
    }
  });
});
