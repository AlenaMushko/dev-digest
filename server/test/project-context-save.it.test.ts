import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { createWorkspace } from './helpers/pr-fixtures.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockEmbedder, MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * project-context-edit — PUT /repos/:id/context/file API acceptance tests (RED before implementation).
 * Real Postgres; documents come from a temp "clone" directory wired to `repos.clone_path`.
 * Every test name starts with the AC it proves.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

class CountingEmbedder extends MockEmbedder {
  count = 0;
  override async embed(texts: string[]): Promise<number[][]> {
    this.count++;
    return super.embed(texts);
  }
}

const ARCH = '# Architecture\n\nThe module `api/` must not import `db/` directly.\n\n## Details\n\nMore.\n';
const FIXTURE: Record<string, string | Buffer> = {
  'docs/architecture.md': ARCH,
  'specs/feature.md': '# Feature spec\n\nFirst paragraph of the feature.\n',
  'notes/todo.md': '# Not in a doc dir\n',
  'docs/big.md': `# Big\n\n${'x'.repeat(65 * 1024)}\n`,
  'docs/binary.md': Buffer.from([0xff, 0xfe, 0xfa, 0x80, 0xc3, 0x28]),
};
const PATH = 'docs/architecture.md';

type App = Awaited<ReturnType<typeof buildApp>>;

d('project-context-edit save API (Testcontainers pg)', () => {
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

  function appWith(overrides: { embedder?: MockEmbedder; llm?: MockLLMProvider } = {}): Promise<App> {
    return buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: {
        embedder: overrides.embedder ?? new MockEmbedder(),
        git: new MockGitClient(),
        llm: { openai: overrides.llm ?? new MockLLMProvider('openai', { structured: {} }) },
      },
    });
  }

  async function makeClone(files: Record<string, string | Buffer> = FIXTURE): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'pce-clone-'));
    dirs.push(dir);
    for (const [rel, data] of Object.entries(files)) {
      const abs = join(dir, rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, data);
    }
    return dir;
  }

  async function mkRepo(ws: string, clonePath: string | null) {
    const name = `pce-repo-${seq++}`;
    const [repo] = await db()
      .insert(t.repos)
      .values({ workspaceId: ws, owner: 'acme', name, fullName: `acme/${name}`, clonePath })
      .returning();
    return repo!;
  }

  async function mkAgent(ws: string) {
    const [a] = await db()
      .insert(t.agents)
      .values({ workspaceId: ws, name: `pce-agent-${seq++}`, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'sys' })
      .returning();
    return a!;
  }

  async function mkSkill(ws: string) {
    const [s] = await db()
      .insert(t.skills)
      .values({ workspaceId: ws, name: `pce-skill-${seq++}`, description: 'd', type: 'custom', source: 'manual', body: 'Prefer small functions.', enabled: true })
      .returning();
    return s!;
  }

  const put = (app: App, repoId: string, body: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: `/repos/${repoId}/context/file`, payload: body });
  const save = (app: App, repoId: string, path: string, content: string, expected_hash: string) =>
    put(app, repoId, { path, content, expected_hash });
  const getFile = (app: App, repoId: string, path: string) =>
    app.inject({ method: 'GET', url: `/repos/${repoId}/context/file?path=${encodeURIComponent(path)}` });
  const list = async (app: App, repoId: string) =>
    (await app.inject({ method: 'GET', url: `/repos/${repoId}/context` })).json() as Array<{ path: string; tokens: number; excerpt: string }>;

  /** Every regular file under `dir` -> bytes, to prove "nothing written anywhere". */
  async function snapshotTree(dir: string, prefix = ''): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) Object.assign(out, await snapshotTree(dir, rel));
      else out[rel] = (await readFile(join(dir, rel))).toString('base64');
    }
    return out;
  }

  // ------------------------------------------------------------------ AC-21
  it('AC-21 GET single file returns content_hash = sha256 of the bytes; null for an oversized document', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);

    const res = await getFile(app, repo.id, PATH);
    expect(res.statusCode).toBe(200);
    expect(res.json().content).toBe(ARCH);
    expect(res.json().content_hash).toBe(sha(Buffer.from(ARCH, 'utf8')));

    const big = await getFile(app, repo.id, 'docs/big.md');
    expect(big.statusCode).toBe(200);
    expect(big.json().content).toBeNull();
    expect(big.json().content_hash).toBeNull();
    await app.close();
  });

  // ------------------------------------------------------------------ AC-22
  it('AC-22 PUT with the current hash writes exactly the UTF-8 bytes and returns the recomputed SpecFile', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const before = (await list(app, repo.id)).find((x) => x.path === PATH)!;
    const content = '# New title\r\n\r\nCRLF stays, ünïcode ✓ stays.\r\n';

    const res = await save(app, repo.id, PATH, content, sha(ARCH));
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.path).toBe(PATH);
    expect(body.content).toBe(content);
    expect(body.size).toBe(Buffer.byteLength(content, 'utf8'));
    expect(body.content_hash).toBe(sha(Buffer.from(content, 'utf8')));
    expect(body.excerpt).toContain('New title');
    expect((await readFile(join(clone, PATH))).equals(Buffer.from(content, 'utf8'))).toBe(true);

    const after = (await list(app, repo.id)).find((x) => x.path === PATH)!;
    expect(after.excerpt).not.toBe(before.excerpt);
    expect(after.excerpt).toContain('New title');
    await app.close();
  });

  it('AC-22 (EC-13) empty content is allowed: file becomes empty, 0 tokens', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);

    const res = await save(app, repo.id, PATH, '', sha(ARCH));
    expect(res.statusCode).toBe(200);
    expect(res.json().size).toBe(0);
    expect(res.json().tokens).toBe(0);
    expect(res.json().content).toBe('');
    expect(res.json().content_hash).toBe(sha(''));
    expect((await readFile(join(clone, PATH))).length).toBe(0);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-24
  it('AC-24 a hash that no longer matches the file on disk gives 409 context_doc_conflict and leaves the file unchanged', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const loaded = await getFile(app, repo.id, PATH);
    const staleHash = loaded.json().content_hash as string;
    expect(staleHash).toBe(sha(ARCH));

    const external = '# Changed by a resync\n';
    await writeFile(join(clone, PATH), external);
    const res = await save(app, repo.id, PATH, '# My draft\n', staleHash);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('context_doc_conflict');
    expect(await readFile(join(clone, PATH), 'utf8')).toBe(external);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-25
  it('AC-25 two parallel saves with the same hash: one 200, one 409; the lock is released after a failing save', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const h0 = sha(ARCH);

    const [a, b] = await Promise.all([
      save(app, repo.id, PATH, '# From tab A\n', h0),
      save(app, repo.id, PATH, '# From tab B\n', h0),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const winner = a.statusCode === 200 ? '# From tab A\n' : '# From tab B\n';
    const loser = a.statusCode === 200 ? b : a;
    expect(loser.json().error.code).toBe('context_doc_conflict');
    expect(await readFile(join(clone, PATH), 'utf8')).toBe(winner);

    // the failing save (409) must not leave the key locked: a save with the fresh hash goes through
    const next = await save(app, repo.id, PATH, '# Third\n', sha(winner));
    expect(next.statusCode).toBe(200);
    expect(await readFile(join(clone, PATH), 'utf8')).toBe('# Third\n');
    await app.close();
  });

  // ------------------------------------------------------------------ AC-26
  it('AC-26 absolute, traversal, NUL, backslash and non-.md paths give 400 invalid_context_path and write nothing', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const tree = await snapshotTree(clone);
    const bad = ['/etc/passwd.md', '../outside.md', 'docs/../x.md', 'docs/a\u0000.md', 'docs\\architecture.md', 'docs/notes.txt'];
    for (const p of bad) {
      const res = await save(app, repo.id, p, '# x\n', sha(ARCH));
      expect(res.statusCode, JSON.stringify(p)).toBe(400);
      expect(res.json().error.code, JSON.stringify(p)).toBe('invalid_context_path');
    }
    expect(await snapshotTree(clone)).toEqual(tree);
    await app.close();
  });

  it('AC-26 an empty path gives 400 invalid_context_path (not a 422 schema error) and writes nothing', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const tree = await snapshotTree(clone);
    const res = await save(app, repo.id, '', '# x\n', sha(ARCH));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_context_path');
    expect(await snapshotTree(clone)).toEqual(tree);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-28
  it('AC-28 content whose UTF-8 encoding is 65,537 bytes (fewer characters) gives 400 context_doc_too_large', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const content = `${'é'.repeat(32768)}x`; // 32,769 characters, 65,537 bytes
    expect(content.length).toBeLessThan(65536);
    expect(Buffer.byteLength(content, 'utf8')).toBe(65537);

    const res = await save(app, repo.id, PATH, content, sha(ARCH));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('context_doc_too_large');
    expect(await readFile(join(clone, PATH), 'utf8')).toBe(ARCH);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-29
  it('AC-29 an existing file > 64 KiB or not UTF-8 gives 400 context_doc_not_editable and is not written', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const bigBytes = await readFile(join(clone, 'docs/big.md'));
    const binBytes = await readFile(join(clone, 'docs/binary.md'));

    const big = await save(app, repo.id, 'docs/big.md', '# small\n', sha(bigBytes));
    expect(big.statusCode).toBe(400);
    expect(big.json().error.code).toBe('context_doc_not_editable');
    const bin = await save(app, repo.id, 'docs/binary.md', '# small\n', sha(binBytes));
    expect(bin.statusCode).toBe(400);
    expect(bin.json().error.code).toBe('context_doc_not_editable');
    expect((await readFile(join(clone, 'docs/big.md'))).equals(bigBytes)).toBe(true);
    expect((await readFile(join(clone, 'docs/binary.md'))).equals(binBytes)).toBe(true);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-31
  it('AC-31 a repo of another workspace or an unknown repo id gives 404 and writes nothing', async () => {
    const app = await appWith();
    const foreign = await createWorkspace(db());
    const foreignClone = await makeClone();
    const foreignRepo = await mkRepo(foreign.id, foreignClone);
    const tree = await snapshotTree(foreignClone);

    const res = await save(app, foreignRepo.id, PATH, '# hijack\n', sha(ARCH));
    expect(res.statusCode).toBe(404);
    const unknown = await save(app, '00000000-0000-4000-8000-000000000000', PATH, '# x\n', sha(ARCH));
    expect(unknown.statusCode).toBe(404);
    expect(await snapshotTree(foreignClone)).toEqual(tree);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-32
  it('AC-32 a repo without a clone gives the existing repo_not_cloned error', async () => {
    const app = await appWith();
    const repo = await mkRepo(workspaceId, null);
    const res = await save(app, repo.id, PATH, '# x\n', sha(ARCH));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('repo_not_cloned');
    await app.close();
  });

  // ------------------------------------------------------------------ AC-35
  it('AC-35 a successful save leaves attachments, agent/skill versions and the discovered paths unchanged', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const agent = await mkAgent(workspaceId);
    const skill = await mkSkill(workspaceId);
    const a = await app.inject({ method: 'PUT', url: `/agents/${agent.id}/context`, payload: { repo_id: repo.id, paths: [PATH] } });
    const s = await app.inject({ method: 'PUT', url: `/skills/${skill.id}/context`, payload: { repo_id: repo.id, paths: [PATH] } });
    expect(a.statusCode).toBe(200);
    expect(s.statusCode).toBe(200);

    const state = async () => ({
      agentRows: await db().select().from(t.agentContextDocs).where(eq(t.agentContextDocs.agentId, agent.id)),
      skillRows: await db().select().from(t.skillContextDocs).where(eq(t.skillContextDocs.skillId, skill.id)),
      agentVersions: await db().select().from(t.agentVersions).where(eq(t.agentVersions.agentId, agent.id)),
      skillVersions: await db().select().from(t.skillVersions).where(eq(t.skillVersions.skillId, skill.id)),
      agent: (await db().select().from(t.agents).where(eq(t.agents.id, agent.id)))[0],
      skill: (await db().select().from(t.skills).where(eq(t.skills.id, skill.id)))[0],
      paths: (await list(app, repo.id)).map((x) => x.path),
    });
    const before = await state();
    const res = await save(app, repo.id, PATH, '# Edited\n', sha(ARCH));
    expect(res.statusCode).toBe(200);
    expect(await state()).toEqual(before);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-36
  it('AC-36 a save issues zero LLM and embedding requests and enqueues no job', async () => {
    const llm = new MockLLMProvider('openai', { structured: {} });
    const embedder = new CountingEmbedder();
    const app = await appWith({ llm, embedder });
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const jobsBefore = (await db().select().from(t.jobs)).length;
    const llmBefore = llm.calls.length;

    const res = await save(app, repo.id, PATH, '# Edited\n', sha(ARCH));
    expect(res.statusCode).toBe(200);
    expect(llm.calls.length).toBe(llmBefore);
    expect(embedder.count).toBe(0);
    expect((await db().select().from(t.jobs)).length).toBe(jobsBefore);
    await app.close();
  });

  // ------------------------------------------------------------------ AC-40
  it('AC-40 a well-formed .md path that is not a discovered document gives 404 context_doc_not_found and writes nothing', async () => {
    const app = await appWith();
    const clone = await makeClone();
    const repo = await mkRepo(workspaceId, clone);
    const tree = await snapshotTree(clone);
    for (const p of ['docs/not-discovered.md', 'notes/todo.md']) {
      const res = await save(app, repo.id, p, '# x\n', sha('# Not in a doc dir\n'));
      expect(res.statusCode, p).toBe(404);
      expect(res.json().error.code, p).toBe('context_doc_not_found');
    }
    expect(await snapshotTree(clone)).toEqual(tree);
    await app.close();
  });
});
