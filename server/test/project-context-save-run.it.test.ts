import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { RunTrace } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * project-context-edit — effect of a save on review runs (RED before implementation).
 * Pattern: server/test/project-context-run.it.test.ts. Every test name starts with the AC it proves.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);
const sha = (s: string) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

const OLD_SENTENCE = 'module `api/` must not import `db/` directly';
const NEW_SENTENCE = 'every handler must validate input with zod schemas';
const OLD_DOC = `# Architecture\n\nThe ${OLD_SENTENCE}.\n`;
const NEW_DOC = `# Architecture\n\nSaved rule: ${NEW_SENTENCE}.\n`;
const PATH = 'docs/architecture.md';

const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;
const CLEAN_REVIEW = { verdict: 'approve', summary: 'ok', score: 100, findings: [] };

type App = Awaited<ReturnType<typeof buildApp>>;

d('project-context-edit save then review runs (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  const dirs: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const [ws] = await pg.handle.db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
    await Promise.all(dirs.map((p) => rm(p, { recursive: true, force: true })));
  });

  const db = () => pg.handle.db;

  const appWith = (llm: MockLLMProvider): Promise<App> =>
    buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: { embedder: new MockEmbedder(), git: new MockGitClient({ diff: DIFF }), llm: { openai: llm } },
    });

  async function makeClone(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'pce-run-'));
    dirs.push(dir);
    for (const [rel, data] of Object.entries(files)) {
      const abs = join(dir, rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, data);
    }
    return dir;
  }

  async function mkRepoAndPr(clonePath: string) {
    const name = `pce-run-${seq++}`;
    const [repo] = await db()
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}`, clonePath })
      .returning();
    const [pr] = await db()
      .insert(t.pullRequests)
      .values({
        workspaceId, repoId: repo!.id, number: 7, title: 'Add rate limiting', author: 'ada', branch: 'feat/rl',
        base: 'main', headSha: 'a1b2c3d4', additions: 1, deletions: 0, filesCount: 1, status: 'needs_review', body: 'body',
      })
      .returning();
    await db().insert(t.prFiles).values({
      prId: pr!.id, path: 'src/config.ts', additions: 1, deletions: 0,
      patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
    });
    return { repo: repo!, pr: pr! };
  }

  async function mkAgent() {
    const [a] = await db()
      .insert(t.agents)
      .values({ workspaceId, name: `pce-run-agent-${seq++}`, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'You review code.', strategy: 'single-pass', repoIntel: false })
      .returning();
    return a!;
  }

  const attach = (agentId: string, repoId: string, paths: string[]) =>
    db().insert(t.agentContextDocs).values(paths.map((path, order) => ({ agentId, repoId, path, order })));

  const savePut = (app: App, repoId: string, content: string, expectedHash: string) =>
    app.inject({ method: 'PUT', url: `/repos/${repoId}/context/file`, payload: { path: PATH, content, expected_hash: expectedHash } });

  async function reviewAndTrace(app: App, prId: string, agentId: string) {
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: { agentId } });
    expect(res.statusCode).toBe(200);
    const runId = (res.json().runs as Array<{ run_id: string }>)[0]!.run_id;
    await waitForPrRuns(db(), prId, { expected: 1 });
    const start = Date.now();
    let raw: unknown;
    for (;;) {
      const tr = await app.inject({ method: 'GET', url: `/runs/${runId}/trace` });
      raw = tr.json();
      if (tr.statusCode === 200 || Date.now() - start > 10_000) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    return { runId, trace: RunTrace.parse(raw) };
  }

  // ------------------------------------------------------------------ AC-37
  it('AC-37 a run started after a successful save snapshots the saved text of the attached document', async () => {
    const llm = new MockLLMProvider('openai', { structured: CLEAN_REVIEW });
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(await makeClone({ [PATH]: OLD_DOC }));
    const agent = await mkAgent();
    await attach(agent.id, repo.id, [PATH]);

    const saved = await savePut(app, repo.id, NEW_DOC, sha(OLD_DOC));
    expect(saved.statusCode).toBe(200);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    const doc = trace.project_context?.documents[0];
    expect(doc?.status).toBe('included');
    expect(doc?.text).toContain(NEW_SENTENCE);
    expect(doc?.text).not.toContain(OLD_SENTENCE);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-38
  it('AC-38 the trace of a run that finished before the save keeps the snapshot text stored at run time', async () => {
    const llm = new MockLLMProvider('openai', { structured: CLEAN_REVIEW });
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(await makeClone({ [PATH]: OLD_DOC }));
    const agent = await mkAgent();
    await attach(agent.id, repo.id, [PATH]);

    const { runId, trace } = await reviewAndTrace(app, pr.id, agent.id);
    expect(trace.project_context?.documents[0]?.text).toContain(OLD_SENTENCE);

    const saved = await savePut(app, repo.id, NEW_DOC, sha(OLD_DOC));
    expect(saved.statusCode).toBe(200);

    const again = RunTrace.parse((await app.inject({ method: 'GET', url: `/runs/${runId}/trace` })).json());
    expect(again.project_context).toEqual(trace.project_context);
    expect(again.project_context?.documents[0]?.text).toContain(OLD_SENTENCE);
    expect(again.project_context?.documents[0]?.text).not.toContain(NEW_SENTENCE);
    await app.close();
  });
});
