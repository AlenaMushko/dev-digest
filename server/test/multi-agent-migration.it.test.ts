import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { runMigrations } from '../src/db/migrate.js';

/**
 * The multi-agent migration applied to a database that already holds data.
 *
 * The target migration is found in meta/_journal.json by its tag suffix
 * `_multi_agent_runs` (exactly one entry, else this test fails loudly), so the
 * test does not depend on its number. A temporary copy of the migrations folder
 * is cut just before that entry; the old schema gets a multi_agent_runs row and
 * agent_runs rows; then the REAL folder is applied and the result is checked.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const MIGRATIONS_DIR = join(__dirname, '../src/db/migrations');

type Sql = ReturnType<typeof postgres>;
type JournalEntry = { idx: number; tag: string };

/** A promise-returning wrapper so `expect(...).rejects` works on postgres.js queries. */
const run = async <T>(q: PromiseLike<T>): Promise<T> => q;

d('multi-agent migration on a populated database (Testcontainers pg)', () => {
  let pg: PgFixture;
  let admin: Sql;
  let sql: Sql;
  let tmpDir: string;
  let dbName: string;
  let url: string;
  const ids = { ws: '', repo: '', pr: '', pr2: '', pr3: '', multi: '', runDone: '', runFailed: '', review: '' };
  let oldRuns: unknown[] = [];
  let oldMulti: { ran_at: Date } | undefined;
  let beforeCounts: { reviews: number; findings: number } = { reviews: 0, findings: 0 };

  beforeAll(async () => {
    pg = await startPg();
    // ---- 1. a migrations folder cut just before the multi-agent migration ----
    const journalPath = join(MIGRATIONS_DIR, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] };
    const targets = journal.entries.filter((e) => e.tag.endsWith('_multi_agent_runs'));
    if (targets.length !== 1) throw new Error(`expected exactly one *_multi_agent_runs journal entry, found ${targets.length}`);
    const cutAt = targets[0]!.idx;
    tmpDir = mkdtempSync(join(tmpdir(), 'ma-migrations-'));
    cpSync(MIGRATIONS_DIR, tmpDir, { recursive: true });
    writeFileSync(join(tmpDir, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx < cutAt) }, null, 2));

    // ---- 2. a fresh database inside the container, migrated to the old schema ----
    dbName = `premigration_${Date.now()}`;
    admin = postgres(pg.url, { max: 1 });
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    const u = new URL(pg.url);
    u.pathname = `/${dbName}`;
    url = u.toString();
    sql = postgres(url, { max: 1 });
    await sql.unsafe('CREATE EXTENSION IF NOT EXISTS vector');
    await migrate(drizzle(sql), { migrationsFolder: tmpDir });

    // ---- 3. pre-feature data (raw SQL: the Drizzle schema already has the new columns) ----
    const [ws] = await sql`INSERT INTO workspaces (name) VALUES ('mig-ws') RETURNING id`;
    ids.ws = ws!.id;
    const [repo] = await sql`INSERT INTO repos (workspace_id, owner, name, full_name) VALUES (${ids.ws}, 'acme', 'mig', 'acme/mig') RETURNING id`;
    ids.repo = repo!.id;
    const mkPr = async (n: number) => {
      const [pr] = await sql`
        INSERT INTO pull_requests (workspace_id, repo_id, number, title, author, branch, base, head_sha)
        VALUES (${ids.ws}, ${ids.repo}, ${n}, 'PR', 'ada', 'feat', 'main', 'sha1') RETURNING id`;
      return pr!.id as string;
    };
    ids.pr = await mkPr(1);
    ids.pr2 = await mkPr(2);
    ids.pr3 = await mkPr(3);
    const [multi] = await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id) VALUES (${ids.ws}, ${ids.pr}) RETURNING id, ran_at`;
    ids.multi = multi!.id;
    oldMulti = { ran_at: multi!.ran_at };
    const [done] = await sql`
      INSERT INTO agent_runs (workspace_id, pr_id, provider, model, duration_ms, tokens_in, tokens_out, status, source, findings_count, grounding, score, blockers, cost_usd)
      VALUES (${ids.ws}, ${ids.pr}, 'openai', 'gpt-4.1', 1234, 111, 222, 'done', 'local', 2, '2/3 passed', 77, 1, 0.0123) RETURNING id`;
    ids.runDone = done!.id;
    const [failed] = await sql`
      INSERT INTO agent_runs (workspace_id, pr_id, provider, model, status, error, source)
      VALUES (${ids.ws}, ${ids.pr}, 'anthropic', 'claude-x', 'failed', 'boom', 'ci') RETURNING id`;
    ids.runFailed = failed!.id;
    const [review] = await sql`INSERT INTO reviews (workspace_id, pr_id, run_id, kind) VALUES (${ids.ws}, ${ids.pr}, ${ids.runDone}, 'review') RETURNING id`;
    ids.review = review!.id;
    await sql`
      INSERT INTO findings (review_id, file, start_line, end_line, severity, category, title, rationale, confidence)
      VALUES (${ids.review}, 'a.ts', 1, 2, 'WARNING', 'bug', 'T', 'R', 0.9)`;
    oldRuns = [...(await sql`SELECT to_jsonb(a) AS j FROM agent_runs a WHERE workspace_id = ${ids.ws} ORDER BY id`)];
    const [rc] = await sql`SELECT (SELECT count(*)::int FROM reviews) AS reviews, (SELECT count(*)::int FROM findings) AS findings`;
    beforeCounts = { reviews: rc!.reviews, findings: rc!.findings };

    // ---- 4. apply the real, latest migrations ----
    await runMigrations(url);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end({ timeout: 5 });
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    await pg?.stop();
  });

  it('AC-111 a pre-existing multi_agent_runs row becomes failed with 0 agents, limit 1 and null completed/recovered/key', async () => {
    const [row] = await sql`SELECT * FROM multi_agent_runs WHERE id = ${ids.multi}`;
    // backfilled values
    expect([row!.status, row!.agent_count, row!.concurrency_limit]).toEqual(['failed', 0, 1]);
    // the new nullable columns stay null
    expect([row!.completed_at, row!.recovered_at, row!.idempotency_key, row!.request_hash]).toEqual([null, null, null, null]);
    // the old values are untouched
    expect(row!.ran_at).toEqual(oldMulti!.ran_at);
    expect([row!.workspace_id, row!.pr_id]).toEqual([ids.ws, ids.pr]);
  });

  it('AC-111 the backfilled failed row does not block a new running launch for the same PR, but a second running one is refused', async () => {
    const [first] = await sql`
      INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit)
      VALUES (${ids.ws}, ${ids.pr}, 'running', 2, 3) RETURNING id`;
    // a new running run is accepted next to the old failed one
    expect(first!.id).toBeTruthy();
    // a second running run for the same PR violates the partial unique index
    await expect(
      run(sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr}, 'running', 1, 1)`),
    ).rejects.toMatchObject({ code: '23505' });
    // once it is finished a new running one is accepted again
    await sql`UPDATE multi_agent_runs SET status = 'done' WHERE id = ${first!.id}`;
    await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr}, 'running', 1, 1)`;
  });

  it('AC-111 the idempotency index is unique per workspace and key, and ignores null keys', async () => {
    await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit, idempotency_key) VALUES (${ids.ws}, ${ids.pr2}, 'done', 1, 1, 'k-1')`;
    // the same key in the same workspace is refused
    await expect(
      run(sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit, idempotency_key) VALUES (${ids.ws}, ${ids.pr3}, 'done', 1, 1, 'k-1')`),
    ).rejects.toMatchObject({ code: '23505' });
    // rows without a key never collide
    await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr3}, 'done', 1, 1)`;
    await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr3}, 'done', 1, 1)`;
    // the same key in another workspace is fine
    const [ws2] = await sql`INSERT INTO workspaces (name) VALUES ('mig-ws-2') RETURNING id`;
    const [repo2] = await sql`INSERT INTO repos (workspace_id, owner, name, full_name) VALUES (${ws2!.id}, 'acme', 'mig2', 'acme/mig2') RETURNING id`;
    const [pr2b] = await sql`
      INSERT INTO pull_requests (workspace_id, repo_id, number, title, author, branch, base, head_sha)
      VALUES (${ws2!.id}, ${repo2!.id}, 1, 'PR', 'ada', 'feat', 'main', 'sha1') RETURNING id`;
    await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit, idempotency_key) VALUES (${ws2!.id}, ${pr2b!.id}, 'done', 1, 1, 'k-1')`;
  });

  it('AC-111 the status CHECK rejects an unknown status', async () => {
    await expect(
      run(sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr2}, 'bogus', 1, 1)`),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('AC-111 deleting a multi_agent_runs row sets multi_agent_run_id to null on the agent runs that pointed to it', async () => {
    const [m] = await sql`INSERT INTO multi_agent_runs (workspace_id, pr_id, status, agent_count, concurrency_limit) VALUES (${ids.ws}, ${ids.pr3}, 'done', 1, 1) RETURNING id`;
    const [r] = await sql`
      INSERT INTO agent_runs (workspace_id, pr_id, provider, model, status, source, multi_agent_run_id)
      VALUES (${ids.ws}, ${ids.pr3}, 'openai', 'gpt-4.1', 'done', 'local', ${m!.id}) RETURNING id`;
    await sql`DELETE FROM multi_agent_runs WHERE id = ${m!.id}`;
    const [after] = await sql`SELECT multi_agent_run_id FROM agent_runs WHERE id = ${r!.id}`;
    // the run survives and is unlinked
    expect(after).toBeDefined();
    expect(after!.multi_agent_run_id).toBeNull();
  });

  it('AC-132 pre-existing agent_runs rows stay standalone and keep every other value', async () => {
    const rows = await sql`SELECT to_jsonb(a) - 'multi_agent_run_id' - 'started_at' AS j FROM agent_runs a WHERE id IN (${ids.runDone}, ${ids.runFailed}) ORDER BY id`;
    // every old column value is identical to before the migration
    expect(rows.map((r) => r.j)).toEqual(oldRuns.map((r) => (r as { j: unknown }).j));
    // the two new columns are null
    const links = await sql`SELECT multi_agent_run_id, started_at FROM agent_runs WHERE id IN (${ids.runDone}, ${ids.runFailed})`;
    expect(links.map((r) => [r.multi_agent_run_id, r.started_at])).toEqual([[null, null], [null, null]]);
    // reviews and findings hanging off them are untouched
    const [rc] = await sql`SELECT (SELECT count(*)::int FROM reviews) AS reviews, (SELECT count(*)::int FROM findings) AS findings`;
    expect({ reviews: rc!.reviews, findings: rc!.findings }).toEqual(beforeCounts);
    const [rev] = await sql`SELECT run_id FROM reviews WHERE id = ${ids.review}`;
    expect(rev!.run_id).toBe(ids.runDone);
  });
});
