import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { and, eq, sql } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { ScriptedLLM } from './helpers/eval-fakes.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

/**
 * Eval data model + case API + run start against a real Postgres (spec AC-1, AC-2, AC-3, AC-19,
 * AC-42, AC-43, AC-49 applied). The model is a scripted fake injected through the container.
 */

const DIFF = [
  'diff --git a/src/config.ts b/src/config.ts',
  '--- a/src/config.ts',
  '+++ b/src/config.ts',
  '@@ -10,3 +10,4 @@',
  ' export const config = {',
  '   port: 3000,',
  '+  flag: true,',
  ' };',
].join('\n');
const caseBody = (name: string) => ({
  name,
  input_diff: DIFF,
  input_files: null,
  input_meta: null,
  expected_output: [{ expect: 'must_find', file: 'src/config.ts', start_line: 12 }],
});

d('eval data model and case/run API (Postgres)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let agentId: string;
  const llm = new ScriptedLLM(() => ({}), { delayMs: 300 });

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(pg.handle.db));
    const [a] = await pg.handle.db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'Security Reviewer')));
    agentId = a!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function makeApp() {
    const config = loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);
    return buildApp({
      config,
      db: pg.handle.db,
      overrides: {
        git: new MockGitClient(),
        github: new MockGitHubClient(),
        llm: { openrouter: llm, openai: llm, anthropic: llm },
      },
    });
  }

  it('AC-1 creates eval_cases, eval_runs (one row per run) and eval_run_results', async () => {
    const cols = async (table: string) =>
      (
        await pg.handle.sql`select column_name from information_schema.columns where table_name = ${table}`
      ).map((r) => r.column_name as string);
    // the per-case shape of eval_runs is gone, the per-run shape is there
    const runs = await cols('eval_runs');
    for (const gone of ['case_id', 'ran_at', 'actual_output', 'pass', 'citation_accuracy']) expect(runs).not.toContain(gone);
    expect(runs).toEqual(expect.arrayContaining(['agent_id', 'workspace_id', 'scope', 'status', 'dataset_hash', 'config_hash', 'grounding_pass_rate', 'cases_snapshot']));
    // eval_run_results exists with per-case counters
    expect(await cols('eval_run_results')).toEqual(expect.arrayContaining(['run_id', 'case_id', 'status', 'tp', 'fp', 'fn', 'invalid_citations']));
  });

  it('AC-1 allows at most one queued or running run per agent, but any number of finished ones', async () => {
    const base = {
      workspaceId,
      agentId,
      scope: 'all' as const,
      provider: 'openai',
      model: 'm',
      agentVersion: 1,
      datasetHash: 'a'.repeat(64),
      configHash: 'b'.repeat(64),
      agentConfig: {},
      casesSnapshot: [],
      casesTotal: 0,
    };
    const db = pg.handle.db;
    await db.insert(t.evalRuns).values({ ...base, status: 'succeeded' });
    await db.insert(t.evalRuns).values({ ...base, status: 'failed' });
    // finished runs never collide
    await db.insert(t.evalRuns).values({ ...base, status: 'queued' });
    // a second active run for the same agent violates the partial unique index
    const err = await db.insert(t.evalRuns).values({ ...base, status: 'running' }).then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect((err as { cause?: { code?: string } }).cause?.code).toBe('23505');
    await db.delete(t.evalRuns).where(eq(t.evalRuns.agentId, agentId));
  });

  it('AC-2 stores source_finding_id and sets it to NULL when the finding is deleted', async () => {
    const db = pg.handle.db;
    const [f] = await db.select().from(t.findings).limit(1);
    expect(f).toBeDefined();
    const [c] = await db
      .insert(t.evalCases)
      .values({ workspaceId, ownerKind: 'agent', ownerId: agentId, name: 'ac2-case', sourceFindingId: f!.id })
      .returning();
    // the reference is stored
    expect(c!.sourceFindingId).toBe(f!.id);
    expect(c!.createdAt).toBeInstanceOf(Date);
    expect(c!.updatedAt).toBeInstanceOf(Date);
    await db.delete(t.findings).where(eq(t.findings.id, f!.id));
    const [after] = await db.select().from(t.evalCases).where(eq(t.evalCases.id, c!.id));
    // the case survives, its pointer is cleared
    expect(after!.sourceFindingId).toBeNull();
    await db.delete(t.evalCases).where(eq(t.evalCases.id, c!.id));
  });

  it('AC-3 creates a case under the agent (201) and answers 409 for a duplicate name', async () => {
    const app = await makeApp();
    const ok = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: caseBody('ac3-a') });
    // created, returning the case and the redaction counts
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ case: { name: 'ac3-a', owner_kind: 'agent', owner_id: agentId }, redactions: {} });
    const dup = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: caseBody('ac3-a') });
    // same name, same agent
    expect(dup.statusCode).toBe(409);
    await app.close();
  });

  it('AC-3 answers 404 for an unknown agent and for an agent of another workspace', async () => {
    const app = await makeApp();
    const [ws2] = await pg.handle.db.insert(t.workspaces).values({ name: 'other-ws' }).returning();
    const [foreign] = await pg.handle.db
      .insert(t.agents)
      .values({ workspaceId: ws2!.id, name: 'Foreign', provider: 'openai', model: 'm', systemPrompt: 'p', enabled: true, version: 1 })
      .returning();
    // control: the same payload is accepted for an agent of the caller's workspace
    const mine = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: caseBody('ac3-control') });
    expect(mine.statusCode).toBe(201);
    // random uuid
    const unknown = await app.inject({ method: 'POST', url: '/agents/00000000-0000-4000-8000-000000000000/eval-cases', payload: caseBody('x') });
    expect(unknown.statusCode).toBe(404);
    // an agent that exists, but not in the caller's workspace
    const other = await app.inject({ method: 'POST', url: `/agents/${foreign!.id}/eval-cases`, payload: caseBody('x') });
    expect(other.statusCode).toBe(404);
    await app.close();
  });

  it('AC-19 EC-12 two concurrent run starts: one 202, one 409 naming the active run, and a single run row', async () => {
    const app = await makeApp();
    await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: caseBody('ac19-case') });
    const [r1, r2] = await Promise.all([
      app.inject({ method: 'POST', url: `/agents/${agentId}/eval-runs`, payload: {} }),
      app.inject({ method: 'POST', url: `/agents/${agentId}/eval-runs`, payload: {} }),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    // exactly one winner
    expect(codes).toEqual([202, 409]);
    const win = (r1.statusCode === 202 ? r1 : r2).json();
    const lose = (r1.statusCode === 409 ? r1 : r2).json();
    // the winner is queued and the loser is told which run is active
    expect(win).toMatchObject({ status: 'queued', run_id: expect.any(String) });
    expect(JSON.stringify(lose)).toContain(win.run_id);
    const rows = await pg.handle.db.select().from(t.evalRuns).where(eq(t.evalRuns.agentId, agentId));
    // one row, not two
    expect(rows).toHaveLength(1);
    // let the run finish so the container can stop cleanly
    for (let i = 0; i < 100; i++) {
      const s = (await app.inject({ method: 'GET', url: `/eval-runs/${win.run_id}` })).json().status;
      if (s === 'succeeded' || s === 'failed') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await app.close();
  });

  it('AC-42 deleting a case leaves stored runs and their results intact', async () => {
    const app = await makeApp();
    const createdRes = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: caseBody('ac42-case') });
    // the case to delete exists
    expect(createdRes.statusCode).toBe(201);
    const caseId = createdRes.json().case.id as string;
    const [run] = await pg.handle.db
      .insert(t.evalRuns)
      .values({
        workspaceId, agentId, scope: 'all', status: 'succeeded', provider: 'openai', model: 'm', agentVersion: 1,
        datasetHash: 'a'.repeat(64), configHash: 'b'.repeat(64), agentConfig: { provider: 'openai', model: 'm', system_prompt: 'p', output_schema: null, strategy: 'single-pass', skills: [] },
        casesSnapshot: [], casesTotal: 1,
      })
      .returning();
    await pg.handle.db.insert(t.evalRunResults).values({
      runId: run!.id, caseId, caseName: 'ac42-case', status: 'pass', findings: [], dropped: [], pass: true,
    });
    const del = await app.inject({ method: 'DELETE', url: `/eval-cases/${caseId}` });
    // deleted
    expect([200, 204]).toContain(del.statusCode);
    const gone = await pg.handle.db.select().from(t.evalCases).where(eq(t.evalCases.id, caseId));
    expect(gone).toHaveLength(0);
    // the run and its result row are still there
    const results = await pg.handle.db.select().from(t.evalRunResults).where(eq(t.evalRunResults.runId, run!.id));
    expect(results).toHaveLength(1);
    expect(results[0]!.caseName).toBe('ac42-case');
    await pg.handle.db.delete(t.evalRuns).where(eq(t.evalRuns.id, run!.id));
    await app.close();
  });

  it('AC-43 seeds at least 8 Security Reviewer cases and a second seed adds none', async () => {
    const count = async () =>
      Number(
        (
          await pg.handle.db
            .select({ n: sql<number>`count(*)` })
            .from(t.evalCases)
            .where(and(eq(t.evalCases.workspaceId, workspaceId), eq(t.evalCases.ownerId, agentId)))
        )[0]!.n,
      );
    await seed(pg.handle.db);
    const first = await count();
    // the curated set is there
    expect(first).toBeGreaterThanOrEqual(8);
    await seed(pg.handle.db);
    // idempotent: names already present are skipped
    expect(await count()).toBe(first);
  });
});

d('AC-49 migration guard applied to a database', () => {
  let pg: PgFixture;
  let folder: string;
  let evalTag: string;

  /** Migrations folder whose journal stops before the eval migration. */
  function folderBeforeEval(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    const src = join(__dirname, '../src/db/migrations');
    cpSync(src, dir, { recursive: true });
    const file = readdirSync(src).find((f) => f.endsWith('.sql') && /eval_run_results/i.test(readFileSync(join(src, f), 'utf8')))!;
    evalTag = file.replace(/\.sql$/, '');
    const jPath = join(dir, 'meta/_journal.json');
    const j = JSON.parse(readFileSync(jPath, 'utf8'));
    j.entries = j.entries.filter((e: { tag: string }) => e.tag !== evalTag);
    writeFileSync(jPath, JSON.stringify(j));
    return dir;
  }

  beforeAll(async () => {
    pg = await startPg();
    folder = folderBeforeEval();
  });
  afterAll(async () => {
    await pg?.stop();
  });

  async function freshDb(name: string) {
    await pg.handle.sql.unsafe(`CREATE DATABASE ${name}`);
    const url = pg.url.replace(/\/[^/]*$/, `/${name}`);
    const raw = postgres(url, { max: 1 });
    await raw`CREATE EXTENSION IF NOT EXISTS vector`;
    await migrate(drizzle(raw), { migrationsFolder: folder });
    return raw;
  }
  const realMigrate = (raw: postgres.Sql) => migrate(drizzle(raw), { migrationsFolder: join(__dirname, '../src/db/migrations') });

  it('AC-49 EC-25 aborts, with an explicit error and no change, when eval_cases holds a row', async () => {
    const raw = await freshDb('guard_rows');
    const [ws] = await raw`insert into workspaces (name) values ('w') returning id`;
    await raw`insert into eval_cases (workspace_id, owner_kind, owner_id, name) values (${ws!.id}, 'agent', gen_random_uuid(), 'legacy')`;
    // the eval migration refuses to run
    await expect(realMigrate(raw)).rejects.toThrow(/abort/i);
    // nothing changed: the old per-case shape is intact and no new table exists
    const cols = (await raw`select column_name from information_schema.columns where table_name = 'eval_runs'`).map((r) => r.column_name);
    expect(cols).toContain('case_id');
    const tables = await raw`select table_name from information_schema.tables where table_name = 'eval_run_results'`;
    expect(tables).toHaveLength(0);
    await raw.end();
  });

  it('AC-49 applies cleanly when both eval tables are empty', async () => {
    const raw = await freshDb('guard_empty');
    // no rows, so the guard lets the migration through
    await expect(realMigrate(raw)).resolves.not.toThrow();
    const tables = await raw`select table_name from information_schema.tables where table_name = 'eval_run_results'`;
    expect(tables).toHaveLength(1);
    await raw.end();
  });
});
