import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  doublePrecision,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { workspaces } from './core';
import { agents } from './agents';
import { pullRequests } from './pulls';

// ============================================================ Observability

export const agentRuns = pgTable('agent_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  prId: uuid('pr_id').references(() => pullRequests.id, { onDelete: 'set null' }),
  ranAt: timestamp('ran_at', { withTimezone: true }).defaultNow().notNull(),
  provider: text('provider'),
  model: text('model'),
  durationMs: integer('duration_ms'),
  tokensIn: integer('tokens_in'),
  tokensOut: integer('tokens_out'),
  status: text('status'),
  /** Failure reason when status='failed' (LLM/API error, timeout, quota, …). */
  error: text('error'),
  source: text('source', { enum: ['local', 'ci'] }).notNull().default('local'),
  findingsCount: integer('findings_count'),
  grounding: text('grounding'),
  /** Review score (0-100) for this run; null on failed/cancelled runs. */
  score: integer('score'),
  /** Findings that tripped the agent's gate (severity ≥ ciFailOn). */
  blockers: integer('blockers'),
  /** USD cost of the run as returned by the review engine (OpenRouter: real
   *  `usage.cost`; others: price-table estimate). Null = unknown / not a done run. */
  costUsd: doublePrecision('cost_usd'),
  /** Multi-agent run this run belongs to; null for standalone runs. */
  multiAgentRunId: uuid('multi_agent_run_id').references((): AnyPgColumn => multiAgentRuns.id, {
    onDelete: 'set null',
  }),
  /** When the run actually left the queue (null = still queued / legacy run). */
  startedAt: timestamp('started_at', { withTimezone: true }),
}, (t) => ({
  multiAgentRunIdx: index('agent_runs_multi_agent_run_idx').on(t.multiAgentRunId),
}));

/** Whole trace of one run as a SINGLE jsonb document. */
export const runTraces = pgTable('run_traces', {
  runId: uuid('run_id')
    .primaryKey()
    .references(() => agentRuns.id, { onDelete: 'cascade' }),
  trace: jsonb('trace').notNull(),
});

export const multiAgentRuns = pgTable(
  'multi_agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    prId: uuid('pr_id')
      .notNull()
      .references(() => pullRequests.id, { onDelete: 'cascade' }),
    ranAt: timestamp('ran_at', { withTimezone: true }).defaultNow().notNull(),
    status: text('status', { enum: ['running', 'done', 'partial', 'failed'] })
      .notNull()
      .default('running'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    recoveredAt: timestamp('recovered_at', { withTimezone: true }),
    agentCount: integer('agent_count').notNull(),
    concurrencyLimit: integer('concurrency_limit').notNull(),
    idempotencyKey: text('idempotency_key'),
    requestHash: text('request_hash'),
  },
  (t) => ({
    statusCheck: check(
      'multi_agent_runs_status_check',
      sql`${t.status} in ('running', 'done', 'partial', 'failed')`,
    ),
    runningPrUq: uniqueIndex('multi_agent_runs_running_pr_uq')
      .on(t.prId)
      .where(sql`${t.status} = 'running'`),
    historyIdx: index('multi_agent_runs_history_idx').on(t.workspaceId, t.prId, t.ranAt.desc()),
    wsIdemUq: uniqueIndex('multi_agent_runs_ws_idem_uq')
      .on(t.workspaceId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  }),
);
