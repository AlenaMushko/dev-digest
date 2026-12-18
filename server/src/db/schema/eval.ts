import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  doublePrecision,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { workspaces } from './core';
import { pullRequests } from './pulls';
import { findings } from './reviews';
import { agents } from './agents';

// ============================================================ Eval / Conformance / Compose

export const evalCases = pgTable(
  'eval_cases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerKind: text('owner_kind', { enum: ['skill', 'agent'] }).notNull(),
    ownerId: uuid('owner_id').notNull(),
    name: text('name').notNull(),
    inputDiff: text('input_diff'),
    inputFiles: jsonb('input_files'),
    inputMeta: jsonb('input_meta'),
    expectedOutput: jsonb('expected_output'),
    notes: text('notes'),
    /** Finding the case was made from; NULL once the finding is deleted (AC-2). */
    sourceFindingId: uuid('source_finding_id').references(() => findings.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('eval_cases_owner_name_uq').on(t.ownerKind, t.ownerId, t.name)],
);

/** One row per RUN of an agent (AC-1, AC-21); per-case rows live in `eval_run_results`. */
export const evalRuns = pgTable(
  'eval_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: ['all', 'case'] }).notNull(),
    status: text('status', { enum: ['queued', 'running', 'succeeded', 'failed'] }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    agentVersion: integer('agent_version').notNull(),
    datasetHash: text('dataset_hash').notNull(),
    configHash: text('config_hash').notNull(),
    agentConfig: jsonb('agent_config').notNull(),
    casesSnapshot: jsonb('cases_snapshot').notNull(),
    casesTotal: integer('cases_total').notNull(),
    casesPassed: integer('cases_passed').notNull().default(0),
    erroredCases: integer('errored_cases').notNull().default(0),
    recall: doublePrecision('recall'),
    precision: doublePrecision('precision'),
    groundingPassRate: doublePrecision('grounding_pass_rate'),
    invalidCitations: integer('invalid_citations').notNull().default(0),
    tp: integer('tp').notNull().default(0),
    fp: integer('fp').notNull().default(0),
    fn: integer('fn').notNull().default(0),
    costUsd: doublePrecision('cost_usd'),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    durationMs: integer('duration_ms'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    // At most one queued/running run per agent; the DB decides concurrent starts (AC-19).
    uniqueIndex('eval_runs_one_active_per_agent_uq')
      .on(t.agentId)
      .where(sql`${t.status} in ('queued','running')`),
    index('eval_runs_agent_created_idx').on(t.agentId, t.createdAt),
  ],
);

/** One row per case of a run. `case_id` has no FK so deleting a case keeps history (AC-42). */
export const evalRunResults = pgTable(
  'eval_run_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => evalRuns.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id').notNull(),
    caseName: text('case_name').notNull(),
    status: text('status', { enum: ['pass', 'fail', 'error'] }).notNull(),
    findings: jsonb('findings').notNull(),
    dropped: jsonb('dropped').notNull(),
    tp: integer('tp').notNull().default(0),
    fp: integer('fp').notNull().default(0),
    fn: integer('fn').notNull().default(0),
    invalidCitations: integer('invalid_citations').notNull().default(0),
    expected: integer('expected').notNull().default(0),
    got: integer('got').notNull().default(0),
    pass: boolean('pass').notNull().default(false),
    durationMs: integer('duration_ms'),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    costUsd: doublePrecision('cost_usd'),
    error: text('error'),
  },
  (t) => [index('eval_run_results_run_idx').on(t.runId)],
);

export const conformanceChecks = pgTable('conformance_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  specId: text('spec_id').notNull(),
  completenessPct: doublePrecision('completeness_pct'),
  items: jsonb('items'),
});

export const composedReviews = pgTable('composed_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  verdict: text('verdict'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  githubReviewId: text('github_review_id'),
});
