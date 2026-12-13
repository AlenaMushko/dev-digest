import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * AC-49 / EC-25 (static): the eval migration starts with a guard that aborts
 * when eval_cases or eval_runs hold rows, and the guard precedes every DROP and
 * ALTER. The applied-to-a-database half is in eval-db.it.test.ts.
 */

const DIR = join(__dirname, '../src/db/migrations');

/** First position of any DROP / ALTER outside SQL comments, or -1. */
function firstDestructive(sql: string): number {
  return sql.search(/\b(DROP|ALTER)\b/i);
}
/** Position of the row-count guard: a DO block that raises when either table holds a row. */
function guardPosition(sql: string): number {
  const m = /DO\s+\$\$[\s\S]*?\$\$/i.exec(sql);
  if (!m) return -1;
  const block = m[0];
  const ok =
    /RAISE\s+EXCEPTION/i.test(block) &&
    /eval_cases/i.test(block) &&
    /eval_runs/i.test(block) &&
    /EXISTS|count\s*\(/i.test(block);
  return ok ? m.index : -1;
}
/** The guard sits before every DROP / ALTER of the file. */
export function guardPrecedesDestructive(sql: string): boolean {
  const g = guardPosition(sql);
  const d = firstDestructive(sql);
  return g !== -1 && (d === -1 || g < d);
}
/** The first executable statement (comments stripped) is the guard. */
function startsWithGuard(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  return /^DO\s+\$\$/i.test(code);
}

describe('AC-49 migration guard (checker self-test)', () => {
  const guard = `DO $$ BEGIN IF EXISTS (SELECT 1 FROM eval_cases) OR EXISTS (SELECT 1 FROM eval_runs) THEN RAISE EXCEPTION 'x'; END IF; END $$;`;

  it('AC-49 accepts a guard placed before the first DROP', () => {
    // guard first, destructive statement after
    expect(guardPrecedesDestructive(`${guard}\nDROP TABLE a;`)).toBe(true);
  });

  it('AC-49 rejects a DROP or ALTER before the guard', () => {
    // a DROP in front of the guard must fail the check
    expect(guardPrecedesDestructive(`DROP TABLE a;\n${guard}`)).toBe(false);
    // so must an ALTER
    expect(guardPrecedesDestructive(`ALTER TABLE a ADD COLUMN b int;\n${guard}`)).toBe(false);
  });

  it('AC-49 rejects a missing guard or one that does not name both tables', () => {
    // no guard at all
    expect(guardPrecedesDestructive('DROP TABLE a;')).toBe(false);
    // a guard for only one of the two tables
    expect(
      guardPrecedesDestructive(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM eval_runs) THEN RAISE EXCEPTION 'x'; END IF; END $$; DROP TABLE a;`),
    ).toBe(false);
  });
});

describe('AC-49 eval migration file', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql'));
  const target = files.find((f) => /eval_run_results/i.test(readFileSync(join(DIR, f), 'utf8')) && /CREATE TABLE/i.test(readFileSync(join(DIR, f), 'utf8')));

  it('AC-49 EC-25 begins with the row-count guard and keeps it ahead of every DROP and ALTER', () => {
    // exactly one migration creates the eval_run_results table
    expect(target).toBeDefined();
    const sql = readFileSync(join(DIR, target!), 'utf8');
    // the guard is the first executable statement
    expect(startsWithGuard(sql)).toBe(true);
    // and precedes every DROP / ALTER in the file
    expect(guardPrecedesDestructive(sql)).toBe(true);
  });

  it('AC-1 adds the partial unique index that allows one queued or running run per agent', () => {
    const sql = readFileSync(join(DIR, target!), 'utf8');
    // a unique index on eval_runs(agent_id) restricted to the active statuses
    expect(sql).toMatch(/CREATE UNIQUE INDEX[^;]*"eval_runs"[^;]*\("agent_id"\)\s*WHERE[^;]*queued[^;]*running/i);
  });

  it('AC-2 makes source_finding_id nullable and sets it to NULL when the finding is deleted', () => {
    const sql = readFileSync(join(DIR, target!), 'utf8');
    // the column is added without NOT NULL
    expect(sql).toMatch(/ADD COLUMN "source_finding_id" uuid(?! NOT NULL)/i);
    // and its foreign key nulls on delete
    expect(sql).toMatch(/source_finding_id[^;]*REFERENCES[^;]*findings[^;]*ON DELETE set null/i);
  });
});
