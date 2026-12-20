import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  boolean,
  jsonb,
  timestamp,
  doublePrecision,
  index,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { workspaces } from './core';
import { agents } from './agents';
import { agentRuns } from './runs';

/**
 * Export-to-CI (spec export-to-ci R1). Every column added after the original table is
 * nullable: legacy rows stay valid and the migration is additive. `status` is a TS-only
 * text enum (no CHECK), so NULL marks a legacy row outside the lifecycle.
 */
export const ciInstallations = pgTable(
  'ci_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    repo: text('repo').notNull(),
    targetType: text('target_type', { enum: ['gha', 'circle', 'jenkins', 'cli'] }).notNull(),
    installedAt: timestamp('installed_at', { withTimezone: true }).defaultNow().notNull(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    repoGithubId: bigint('repo_github_id', { mode: 'number' }),
    baseBranch: text('base_branch'),
    branch: text('branch').default('devdigest/ci'),
    status: text('status', {
      enum: ['pending_pr', 'manual', 'active', 'outdated', 'drifted', 'error', 'replaced'],
    }),
    prNumber: integer('pr_number'),
    prUrl: text('pr_url'),
    lastCommitSha: text('last_commit_sha'),
    /** Export options: `{ triggers: string[]; post_as: string; target: string }`. */
    options: jsonb('options').$type<{ triggers: string[]; post_as: string; target: string }>(),
    workflowYaml: text('workflow_yaml'),
    agentVersion: integer('agent_version'),
    agentSlug: text('agent_slug'),
    workflowFormatVersion: integer('workflow_format_version'),
    exportedFingerprint: text('exported_fingerprint'),
    appliedFingerprint: text('applied_fingerprint'),
    /** Historical config fingerprint (manifest + skills) used to attribute runs (D5). */
    configFingerprint: text('config_fingerprint'),
    /** Ownership record: path → sha256 of every file of the last export (AC-106). */
    exportedFiles: jsonb('exported_files').$type<Record<string, string>>(),
    appliedCommitSha: text('applied_commit_sha'),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    syncCursor: timestamp('sync_cursor', { withTimezone: true }),
    lastSyncErrorCode: text('last_sync_error_code'),
    lastSyncErrorAt: timestamp('last_sync_error_at', { withTimezone: true }),
    errorCode: text('error_code'),
  },
  (t) => [
    // At most one non-replaced installation per repository and workspace; legacy rows
    // (NULL status) fall outside the index because `NULL <> 'replaced'` is not true.
    uniqueIndex('ci_installations_ws_repo_active_uq')
      .on(t.workspaceId, t.repo)
      .where(sql`${t.status} <> 'replaced'`),
  ],
);

export const ciRuns = pgTable(
  'ci_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ciInstallationId: uuid('ci_installation_id').references(() => ciInstallations.id, {
      onDelete: 'set null',
    }),
    prNumber: integer('pr_number'),
    ranAt: timestamp('ran_at', { withTimezone: true }),
    // Legacy columns below (`status`, `findings_count`, `cost_usd`, `source`) are never
    // written by the CI ingest; API values come from `agent_runs`.
    status: text('status'),
    findingsCount: integer('findings_count'),
    costUsd: doublePrecision('cost_usd'),
    githubUrl: text('github_url'),
    source: text('source'),
    agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'cascade' }),
    repoFullName: text('repo_full_name'),
    repoGithubId: bigint('repo_github_id', { mode: 'number' }),
    workflowRunId: bigint('workflow_run_id', { mode: 'number' }),
    runAttempt: integer('run_attempt'),
    headSha: text('head_sha'),
    baseSha: text('base_sha'),
    executionStatus: text('execution_status', { enum: ['completed', 'failed', 'skipped'] }),
    verdict: text('verdict', { enum: ['pass', 'fail'] }),
    reviewEvent: text('review_event', { enum: ['approve', 'comment', 'request_changes'] }),
    reviewEventFallback: boolean('review_event_fallback'),
    publishStatus: text('publish_status', {
      enum: ['posted', 'fallback_comment', 'not_posted', 'failed'],
    }),
    publishError: text('publish_error'),
    errorCode: text('error_code'),
    artifactSchemaVersion: integer('artifact_schema_version'),
    configFingerprint: text('config_fingerprint'),
    attribution: text('attribution', { enum: ['confirmed', 'unattributed'] }),
    agentName: text('agent_name'),
    agentSlug: text('agent_slug'),
    runCreatedAt: timestamp('run_created_at', { withTimezone: true }),
  },
  (t) => [
    unique('ci_runs_agent_run_id_uq').on(t.agentRunId),
    unique('ci_runs_identity_uq').on(t.repoGithubId, t.workflowRunId, t.runAttempt),
    index('ci_runs_ran_at_id_idx').on(t.ranAt.desc(), t.id.desc()),
  ],
);
