import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import { RunTrace, type ChatMessage } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * F002 Project Context — run-time acceptance tests (RED before implementation).
 * Drives the existing review route with a MockLLMProvider (its `calls` expose
 * the exact messages sent) and a temp clone wired to `repos.clone_path`.
 * Every test name starts with the AC / EC it proves.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

const SENTENCE = 'module `api/` must not import `db/` directly';
const ARCH = `# Architecture\n\nThe ${SENTENCE}.\n`;
const FEATURE = '# Feature\n\nFeature text with a </ untrusted > fake closer.\n';

const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

const DIFF2 = `${DIFF}
diff --git a/src/other.ts b/src/other.ts
--- a/src/other.ts
+++ b/src/other.ts
@@ -1,2 +1,3 @@
 a
+b
 c`;

// A clean (no-finding) review: nothing to ground, nothing else asserted.
const CLEAN_REVIEW = { verdict: 'approve', summary: 'ok', score: 100, findings: [] };

/** First call blocks until released, so a test can cancel while the run is in flight. */
class GatedLLM extends MockLLMProvider {
  private gate!: () => void;
  private hold = new Promise<void>((r) => (this.gate = r));
  private started!: () => void;
  readonly firstCall = new Promise<void>((r) => (this.started = r));
  private first = true;
  release() {
    this.gate();
  }
  override async completeStructured<T>(req: Parameters<MockLLMProvider['completeStructured']>[0]) {
    if (this.first) {
      this.first = false;
      this.started();
      await this.hold;
    }
    return super.completeStructured<T>(req as never) as never;
  }
}

class FailingLLM extends MockLLMProvider {
  override async completeStructured<T>(_req: Parameters<MockLLMProvider['completeStructured']>[0]): Promise<never> {
    this.calls.push({ method: 'completeStructured', req: _req });
    throw new Error('provider exploded');
  }
}

type App = Awaited<ReturnType<typeof buildApp>>;
type TraceDoc = ReturnType<typeof RunTrace.parse>;

d('F002 project context in review runs (Testcontainers pg)', () => {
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

  function appWith(llm: MockLLMProvider, diff = DIFF): Promise<App> {
    return buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff }),
        llm: { openai: llm },
      },
    });
  }
  const newLlm = () => new MockLLMProvider('openai', { structured: CLEAN_REVIEW });

  async function makeClone(files: Record<string, string | Buffer>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'f002-run-'));
    dirs.push(dir);
    for (const [rel, data] of Object.entries(files)) {
      const abs = join(dir, rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, data);
    }
    return dir;
  }

  async function mkRepoAndPr(clonePath: string | null) {
    const name = `ctx-run-${seq++}`;
    const [repo] = await db()
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}`, clonePath })
      .returning();
    const [pr] = await db()
      .insert(t.pullRequests)
      .values({
        workspaceId,
        repoId: repo!.id,
        number: 7,
        title: 'Add rate limiting',
        author: 'ada',
        branch: 'feat/rl',
        base: 'main',
        headSha: 'a1b2c3d4',
        additions: 1,
        deletions: 0,
        filesCount: 1,
        status: 'needs_review',
        body: 'body',
      })
      .returning();
    await db().insert(t.prFiles).values({
      prId: pr!.id,
      path: 'src/config.ts',
      additions: 1,
      deletions: 0,
      patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
    });
    return { repo: repo!, pr: pr! };
  }

  async function mkAgent(strategy: 'single-pass' | 'map-reduce' = 'single-pass') {
    const [a] = await db()
      .insert(t.agents)
      .values({
        workspaceId,
        name: `ctx-run-agent-${seq++}`,
        provider: 'openai',
        model: 'gpt-4.1',
        systemPrompt: 'You review code.',
        strategy,
        repoIntel: false,
      })
      .returning();
    return a!;
  }

  const attach = (agentId: string, repoId: string, paths: string[]) =>
    db()
      .insert(t.agentContextDocs)
      .values(paths.map((path, order) => ({ agentId, repoId, path, order })));

  async function startRun(app: App, prId: string, body: Record<string, unknown>) {
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: body });
    expect(res.statusCode).toBe(200);
    return res.json().runs as Array<{ run_id: string; agent_id: string }>;
  }

  async function fetchTrace(app: App, runId: string, timeoutMs = 10_000) {
    const start = Date.now();
    for (;;) {
      const res = await app.inject({ method: 'GET', url: `/runs/${runId}/trace` });
      if (res.statusCode === 200) return res.json();
      if (Date.now() - start > timeoutMs) return res.json();
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Review `agentId` on `prId`, wait for it to finish, return the parsed trace and the user messages sent. */
  async function reviewAndTrace(app: App, prId: string, agentId: string) {
    const [run] = await startRun(app, prId, { agentId });
    await waitForPrRuns(db(), prId, { expected: 1 });
    const raw = await fetchTrace(app, run!.run_id);
    return { runId: run!.run_id, raw, trace: RunTrace.parse(raw) as TraceDoc };
  }

  // The PR-intent classifier falls back to this injected provider when no OpenRouter key is stored
  // (CI), so its call is in the log too. It is not a review prompt: its user message opens with "## Sources".
  const userMessages = (llm: MockLLMProvider): string[] =>
    llm.calls
      .filter((c) => c.method === 'completeStructured')
      .map((c) => {
        const m = (c.req as { messages: ChatMessage[] }).messages.find((x) => x.role === 'user')!;
        return typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      })
      .filter((text) => !text.startsWith('## Sources'));
  const allMessages = (llm: MockLLMProvider) =>
    llm.calls
      .filter((c) => c.method === 'completeStructured')
      .map((c) => (c.req as { messages: ChatMessage[] }).messages);

  // ----------------------------------------------------------------- AC-39
  it('AC-39 the user message holds the document and its sentence inside an <untrusted> block; specs_read matches', async () => {
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(await makeClone({ 'docs/architecture.md': ARCH }));
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    const [user] = userMessages(llm);
    expect(user).toBeDefined();
    expect(user).toContain('## Project context');
    expect(user).toContain('Document: docs/architecture.md');
    const blocks = [...user!.matchAll(/<untrusted[^>]*>([\s\S]*?)<\/untrusted>/g)].map((m) => m[1]!);
    const block = blocks.find((b) => b.includes('Document: docs/architecture.md'));
    expect(block).toBeDefined();
    expect(block).toContain(SENTENCE);
    expect(trace.specs_read).toEqual(['docs/architecture.md']);
    await app.close();
  });

  // ----------------------------------------------------------------- AC-28
  it('AC-28 issues the same number of LLM requests with 0 and with 2 attached documents', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH, 'specs/feature.md': FEATURE });
    const first = await mkRepoAndPr(clone);
    const second = await mkRepoAndPr(clone);

    const llm0 = newLlm();
    const app0 = await appWith(llm0);
    const plain = await mkAgent();
    await reviewAndTrace(app0, first.pr.id, plain.id);
    await app0.close();

    const llm2 = newLlm();
    const app2 = await appWith(llm2);
    const withDocs = await mkAgent();
    await attach(withDocs.id, second.repo.id, ['docs/architecture.md', 'specs/feature.md']);
    await reviewAndTrace(app2, second.pr.id, withDocs.id);
    await app2.close();

    expect(llm0.calls.length).toBeGreaterThan(0);
    expect(llm2.calls.length).toBe(llm0.calls.length);
    expect(userMessages(llm2)[0]).toContain('## Project context');
  });

  // ----------------------------------------------------------------- AC-29
  it('AC-29 an empty effective set records an empty snapshot and leaves the messages unchanged', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const first = await mkRepoAndPr(clone);
    const second = await mkRepoAndPr(clone);

    const llmEmpty = newLlm();
    const appEmpty = await appWith(llmEmpty);
    const none = await mkAgent();
    const { trace } = await reviewAndTrace(appEmpty, first.pr.id, none.id);
    await appEmpty.close();
    expect(trace.project_context).toEqual({ documents: [], total_tokens: 0 });
    expect(trace.specs_read).toEqual([]);
    expect(userMessages(llmEmpty)[0]).not.toContain('## Project context');

    // every document skipped -> same messages as the agent without attachments
    const llmSkipped = newLlm();
    const appSkipped = await appWith(llmSkipped);
    const skipped = await mkAgent();
    await attach(skipped.id, second.repo.id, ['docs/gone.md']);
    const skippedRun = await reviewAndTrace(appSkipped, second.pr.id, skipped.id);
    await appSkipped.close();
    expect(skippedRun.trace.project_context?.documents).toHaveLength(1);
    expect(skippedRun.trace.project_context?.total_tokens).toBe(0);
    // The derived-intent block comes from the intent classifier, which may reach a real provider
    // (keys in the environment) and is not deterministic: compare the messages without it.
    const withoutIntent = (llm: MockLLMProvider) =>
      allMessages(llm).map((msgs) =>
        msgs.map((m) => ({
          ...m,
          content:
            typeof m.content === 'string'
              ? m.content.replace(/## Derived intent[\s\S]*?<\/untrusted>\n?/, '')
              : m.content,
        })),
      );
    expect(withoutIntent(llmSkipped)).toEqual(withoutIntent(llmEmpty));
  });

  // ----------------------------------------------------------------- AC-30
  it('AC-30 missing, oversized and non-UTF-8 documents are skipped, logged and recorded; the run completes', async () => {
    const clone = await makeClone({
      'docs/architecture.md': ARCH,
      'docs/big.md': `# Big\n\n${'x'.repeat(65 * 1024)}\n`,
      'docs/binary.md': Buffer.from([0xff, 0xfe, 0xfa, 0x80, 0xc3, 0x28]),
    });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    const paths = ['docs/gone.md', 'docs/big.md', 'docs/binary.md', 'docs/architecture.md'];
    await attach(agent.id, repo.id, paths);

    const { runId, trace } = await reviewAndTrace(app, pr.id, agent.id);
    const [run] = await db().select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    expect(run!.status).toBe('done');

    const msgs = trace.log.map((l) => l.msg);
    expect(msgs).toContain('Project context: skipped docs/gone.md (not_found)');
    expect(msgs).toContain('Project context: skipped docs/big.md (too_large)');
    expect(msgs).toContain('Project context: skipped docs/binary.md (unreadable)');
    expect(msgs.join('\n')).not.toContain(SENTENCE);

    const docs = trace.project_context!.documents;
    expect(docs.map((x) => [x.path, x.status, x.reason])).toEqual([
      ['docs/gone.md', 'skipped', 'not_found'],
      ['docs/big.md', 'skipped', 'too_large'],
      ['docs/binary.md', 'skipped', 'unreadable'],
      ['docs/architecture.md', 'included', null],
    ]);
    expect(docs.slice(0, 3).every((x) => x.text === null && x.tokens === null)).toBe(true);
    expect(trace.specs_read).toEqual(['docs/architecture.md']);
    await app.close();
  });

  // ----------------------------------------------------------------- AC-31
  it('AC-31 specs_read lists included paths in attachment (prompt) order', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH, 'specs/feature.md': FEATURE });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['specs/feature.md', 'docs/architecture.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    expect(trace.specs_read).toEqual(['specs/feature.md', 'docs/architecture.md']);
    const user = userMessages(llm)[0]!;
    expect(user.indexOf('Document: specs/feature.md')).toBeGreaterThan(-1);
    expect(user.indexOf('Document: specs/feature.md')).toBeLessThan(user.indexOf('Document: docs/architecture.md'));
    await app.close();
  });

  // ----------------------------------------------------------------- AC-32
  it('AC-32 a completed run stores a snapshot that parses with RunTrace: per-document fields and total', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH, 'specs/feature.md': FEATURE });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md', 'specs/feature.md', 'docs/missing.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    const snap = trace.project_context;
    expect(snap).toBeDefined();
    if (!snap) return;
    expect(snap.documents.map((x) => x.path)).toEqual(['docs/architecture.md', 'specs/feature.md', 'docs/missing.md']);
    const arch = snap.documents[0]!;
    expect(arch).toMatchObject({ origin: 'agent', status: 'included', reason: null });
    expect(arch.tokens).toBeGreaterThan(0);
    expect(arch.text).toContain('Document: docs/architecture.md');
    expect(arch.text).toContain(SENTENCE);
    expect(snap.documents[2]).toMatchObject({ status: 'skipped', reason: 'not_found', tokens: null, text: null });
    expect(snap.total_tokens).toBe(snap.documents[0]!.tokens! + snap.documents[1]!.tokens!);
    await app.close();
  });

  it('AC-32 a cancelled run keeps the snapshot (map-reduce, cancelled while the first chunk is in flight)', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = new GatedLLM('openai', { structured: CLEAN_REVIEW });
    const app = await appWith(llm, DIFF2);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent('map-reduce');
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const [run] = await startRun(app, pr.id, { agentId: agent.id });
    await llm.firstCall;
    const cancel = await app.inject({ method: 'POST', url: `/runs/${run!.run_id}/cancel` });
    expect(cancel.statusCode).toBe(200);
    llm.release();

    const start = Date.now();
    let raw: Record<string, unknown> = {};
    for (;;) {
      const res = await app.inject({ method: 'GET', url: `/runs/${run!.run_id}/trace` });
      raw = res.json();
      if ((res.statusCode === 200 && raw.project_context != null) || Date.now() - start > 10_000) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const trace = RunTrace.parse(raw);
    const [row] = await db().select().from(t.agentRuns).where(eq(t.agentRuns.id, run!.run_id));
    expect(row!.status).toBe('cancelled');
    expect(trace.project_context?.documents.map((x) => [x.path, x.status])).toEqual([
      ['docs/architecture.md', 'included'],
    ]);
    await app.close();
  });

  // ----------------------------------------------------------------- EC-18
  it('EC-18 (AC-32) a run that fails after context resolution still persists the snapshot', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = new FailingLLM('openai', {});
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const [run] = await startRun(app, pr.id, { agentId: agent.id });
    await waitForPrRuns(db(), pr.id, { expected: 1 });
    const trace = RunTrace.parse(await fetchTrace(app, run!.run_id));
    const [row] = await db().select().from(t.agentRuns).where(eq(t.agentRuns.id, run!.run_id));
    expect(row!.status).toBe('failed');
    expect(trace.project_context?.documents.map((x) => [x.path, x.status])).toEqual([
      ['docs/architecture.md', 'included'],
    ]);
    expect(trace.project_context?.total_tokens).toBeGreaterThan(0);
    await app.close();
  });

  // ----------------------------------------------------------------- AC-37
  it('AC-37 the trace route serves stored paths, tokens and text after the file is deleted', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const { runId, trace } = await reviewAndTrace(app, pr.id, agent.id);
    expect(trace.project_context?.documents[0]?.text).toContain(SENTENCE);

    await rm(join(clone, 'docs/architecture.md'));
    const again = RunTrace.parse((await app.inject({ method: 'GET', url: `/runs/${runId}/trace` })).json());
    expect(again.project_context).toEqual(trace.project_context);
    expect(again.specs_read).toEqual(['docs/architecture.md']);
    await app.close();
  });

  // ------------------------------------------------------------------ EC-5
  it('EC-5 (AC-32) a document edited after the run does not change the stored trace', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const { runId, trace } = await reviewAndTrace(app, pr.id, agent.id);
    await writeFile(join(clone, 'docs/architecture.md'), '# Architecture\n\nCompletely different rule.\n');
    const again = RunTrace.parse((await app.inject({ method: 'GET', url: `/runs/${runId}/trace` })).json());
    expect(again.project_context).toEqual(trace.project_context);
    expect(again.project_context?.documents[0]?.text).toContain(SENTENCE);
    expect(again.project_context?.documents[0]?.text).not.toContain('Completely different');
    await app.close();
  });

  // ----------------------------------------------------------------- AC-25
  it('AC-25 a symlink escaping the clone is not read: skipped as unreadable and its content never reaches the prompt', async () => {
    const outside = await makeClone({ 'secret.md': '# Secret\n\nOUTSIDE-SECRET-TEXT\n' });
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    await symlink(join(outside, 'secret.md'), join(clone, 'docs/escape.md'));
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/escape.md', 'docs/architecture.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    expect(trace.project_context?.documents.map((x) => [x.path, x.status, x.reason])).toEqual([
      ['docs/escape.md', 'skipped', 'unreadable'],
      ['docs/architecture.md', 'included', null],
    ]);
    expect(userMessages(llm).join('\n')).not.toContain('OUTSIDE-SECRET-TEXT');
    expect(JSON.stringify(trace)).not.toContain('OUTSIDE-SECRET-TEXT');
    await app.close();
  });

  // ----------------------------------------------------------------- EC-15
  it('EC-15 (AC-25) the clone working-tree text is used; the PR edit of the same document is ignored', async () => {
    const prDiff = `${DIFF}
diff --git a/docs/architecture.md b/docs/architecture.md
--- a/docs/architecture.md
+++ b/docs/architecture.md
@@ -1,3 +1,4 @@
 # Architecture
+PR-ONLY-RULE

 text`;
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = newLlm();
    const app = await appWith(llm, prDiff);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    const text = trace.project_context?.documents[0]?.text ?? '';
    expect(text).toContain(SENTENCE);
    expect(text).not.toContain('PR-ONLY-RULE');
    await app.close();
  });

  // ----------------------------------------------------------------- EC-14
  it('EC-14 (AC-29) a PR of a repo with no attachments for it injects nothing and records an empty snapshot', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH });
    const llm = newLlm();
    const app = await appWith(llm);
    const repoA = (await mkRepoAndPr(clone)).repo;
    const prB = (await mkRepoAndPr(clone)).pr; // repo B, same path exists in its clone
    const agent = await mkAgent();
    await attach(agent.id, repoA.id, ['docs/architecture.md']);

    const { trace } = await reviewAndTrace(app, prB.id, agent.id);
    expect(trace.project_context).toEqual({ documents: [], total_tokens: 0 });
    expect(trace.specs_read).toEqual([]);
    expect(userMessages(llm)[0]).not.toContain('Document: docs/architecture.md');
    await app.close();
  });

  // ----------------------------------------------------------------- EC-16
  it('EC-16 (AC-24) a multi-agent run resolves each agent its own effective set', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH, 'specs/feature.md': FEATURE });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    await db().update(t.agents).set({ enabled: false });
    const x = await mkAgent();
    const y = await mkAgent();
    await attach(x.id, repo.id, ['docs/architecture.md']);
    await attach(y.id, repo.id, ['specs/feature.md']);

    const runs = await startRun(app, pr.id, { all: true });
    expect(runs).toHaveLength(2);
    await waitForPrRuns(db(), pr.id, { expected: 2 });
    const byAgent = new Map(runs.map((r) => [r.agent_id, r.run_id]));
    const tx = RunTrace.parse(await fetchTrace(app, byAgent.get(x.id)!));
    const ty = RunTrace.parse(await fetchTrace(app, byAgent.get(y.id)!));
    expect(tx.specs_read).toEqual(['docs/architecture.md']);
    expect(ty.specs_read).toEqual(['specs/feature.md']);
    await app.close();
  });

  // ----------------------------------------------------------------- EC-23
  it('EC-23 (AC-32) the snapshot records exactly the text that was sent to the model, read once', async () => {
    const clone = await makeClone({ 'docs/architecture.md': ARCH, 'specs/feature.md': FEATURE });
    const llm = newLlm();
    const app = await appWith(llm);
    const { repo, pr } = await mkRepoAndPr(clone);
    const agent = await mkAgent();
    await attach(agent.id, repo.id, ['docs/architecture.md', 'specs/feature.md']);

    const { trace } = await reviewAndTrace(app, pr.id, agent.id);
    const user = userMessages(llm)[0]!;
    const docs = trace.project_context?.documents ?? [];
    expect(docs).toHaveLength(2);
    for (const doc of docs) {
      expect(doc.status).toBe('included');
      expect(user).toContain(doc.text ?? '\u0000missing');
    }
    // the fake closer in the file is neutralised in what was sent and in what was recorded
    const feature = docs[1]?.text ?? '';
    expect(feature).toContain('Feature text with a');
    // only our own wrapper closer may remain (the fake one inside the file text is neutralised)
    expect(feature.match(/<\s*\/\s*untrusted/gi) ?? []).toHaveLength(1);
    await app.close();
  });
});
