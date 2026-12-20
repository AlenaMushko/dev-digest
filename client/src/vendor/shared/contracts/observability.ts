import { z } from 'zod';
import { FindingCategory, Severity } from './findings.js';
import { FindingRecord } from './review-api.js';

/**
 * A5 — Observability / Multi-agent contracts (L07).
 *
 * These are NEW contracts (A5 owns this file; the barrel re-exports it). They
 * sit alongside A2's `review-api.ts`:
 *   - MultiAgentRun        the response of POST /pulls/:id/multi-agent-run
 *   - AgentColumn          one agent's column in the multi-agent view
 *   - FindingGroup         where agents agree / disagree on the same place
 *   - AgentStats           per-agent quality aggregates (GET /agents/:id/stats)
 *   - CuratorResult        the cross-session memory curator outcome
 *
 * The single-document run trace itself stays in `contracts/trace.ts` (RunTrace).
 */

// ---------------------------------------------------------------------------
// Multi-Agent Review
// ---------------------------------------------------------------------------

/** A finding as surfaced in a multi-agent column (subset of FindingRecord). */
export const AgentColumnFinding = z.object({
  id: z.string(),
  severity: Severity,
  category: z.string(),
  title: z.string(),
  file: z.string(),
  start_line: z.number().int(),
  kind: z.string().nullish(),
});
export type AgentColumnFinding = z.infer<typeof AgentColumnFinding>;

/** Lifecycle status of a multi-agent run. */
export const MultiAgentRunStatus = z.enum(['running', 'done', 'partial', 'failed']);
export type MultiAgentRunStatus = z.infer<typeof MultiAgentRunStatus>;

/** How much of the run cost is known. */
export const CostStatus = z.enum(['complete', 'partial', 'unknown']);
export type CostStatus = z.infer<typeof CostStatus>;

/** Status of one agent's column. */
export const AgentColumnStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled']);
export type AgentColumnStatus = z.infer<typeof AgentColumnStatus>;

export const FindingGroupKind = z.enum(['conflict', 'coverage_gap', 'agreement']);
export type FindingGroupKind = z.infer<typeof FindingGroupKind>;

export const ConflictReason = z.enum(['severity', 'category']);
export type ConflictReason = z.infer<typeof ConflictReason>;

export const GroupTakeState = z.enum(['flagged', 'did_not_flag', 'pending', 'failed', 'cancelled']);
export type GroupTakeState = z.infer<typeof GroupTakeState>;

/** Body of POST /pulls/:id/multi-agent-run. */
export const MultiAgentRunRequest = z.object({
  agent_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(8)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'agent_ids must be distinct' }),
});
export type MultiAgentRunRequest = z.infer<typeof MultiAgentRunRequest>;

/** One agent's result column in the multi-agent review. */
export const AgentColumn = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  status: AgentColumnStatus,
  error: z.string().nullable(),
  verdict: z.string().nullable(),
  score: z.number().int().nullable(),
  summary: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  cost_usd: z.number().nullable(),
  findings: z.array(FindingRecord),
});
export type AgentColumn = z.infer<typeof AgentColumn>;

/** One agent's stance on a finding group. */
export const GroupTake = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  state: GroupTakeState,
  severity: Severity.nullable(),
  category: FindingCategory.nullable(),
  finding_ids: z.array(z.string()),
});
export type GroupTake = z.infer<typeof GroupTake>;

/** Findings of several agents about the same place, grouped deterministically. */
export const FindingGroup = z.object({
  id: z.string(),
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  title: z.string(),
  kind: FindingGroupKind,
  conflict_reasons: z.array(ConflictReason),
  pending: z.boolean(),
  takes: z.array(GroupTake),
});
export type FindingGroup = z.infer<typeof FindingGroup>;

/** Response of POST /pulls/:id/multi-agent-run and GET /multi-agent-runs/:id. */
export const MultiAgentRun = z.object({
  id: z.string(),
  pr_id: z.string(),
  pr_number: z.number().int().nullish(),
  ran_at: z.string(),
  status: MultiAgentRunStatus,
  completed_at: z.string().nullable(),
  recovered_at: z.string().nullable(),
  elapsed_ms: z.number().int().nullable(),
  agent_count: z.number().int(),
  concurrency_limit: z.number().int(),
  global_concurrency_limit: z.number().int(),
  total_cost_usd: z.number().nullable(),
  cost_status: CostStatus,
  cost_known_count: z.number().int(),
  columns: z.array(AgentColumn),
  groups: z.array(FindingGroup),
  ungrouped_finding_ids: z.array(z.string()),
});
export type MultiAgentRun = z.infer<typeof MultiAgentRun>;

/** One row of GET /pulls/:id/multi-agent-runs. */
export const MultiAgentRunSummary = z.object({
  id: z.string(),
  ran_at: z.string(),
  status: MultiAgentRunStatus,
  agent_count: z.number().int(),
  elapsed_ms: z.number().int().nullable(),
  total_cost_usd: z.number().nullable(),
  cost_status: CostStatus,
});
export type MultiAgentRunSummary = z.infer<typeof MultiAgentRunSummary>;

/** One row of GET /repos/:id/multi-agent-runs: a summary plus the PR it ran on. */
export const RepoMultiAgentRunSummary = MultiAgentRunSummary.extend({
  pr_id: z.string(),
  pr_number: z.number().int(),
  pr_title: z.string(),
});
export type RepoMultiAgentRunSummary = z.infer<typeof RepoMultiAgentRunSummary>;

/** Estimate for one agent from comparable run history. */
export const AgentRunEstimate = z.object({
  agent_id: z.string(),
  provider: z.string(),
  model: z.string(),
  duration_sample_size: z.number().int(),
  avg_duration_ms: z.number().nullable(),
  cost_sample_size: z.number().int(),
  avg_cost_usd: z.number().nullable(),
});
export type AgentRunEstimate = z.infer<typeof AgentRunEstimate>;

/** Response of GET /agents/run-estimates. */
export const AgentRunEstimates = z.object({
  concurrency_limit: z.number().int(),
  global_concurrency_limit: z.number().int(),
  window: z.number().int(),
  agents: z.array(AgentRunEstimate),
});
export type AgentRunEstimates = z.infer<typeof AgentRunEstimates>;

// ---------------------------------------------------------------------------
// Per-agent Stats (GET /agents/:id/stats)
// ---------------------------------------------------------------------------

/** A single (date, value) point for a sparkline/trend. */
export const StatPoint = z.object({ label: z.string(), value: z.number() });
export type StatPoint = z.infer<typeof StatPoint>;

export const AgentStats = z.object({
  agent_id: z.string(),
  agent_name: z.string(),
  runs: z.number().int(),
  findings_total: z.number().int(),
  /** accept-rate is the headline quality signal. 0..1 over acted findings. */
  accepted: z.number().int(),
  dismissed: z.number().int(),
  pending: z.number().int(),
  accept_rate: z.number().nullable(),
  dismiss_rate: z.number().nullable(),
  avg_findings_per_run: z.number().nullable(),
  total_cost_usd: z.number().nullable(),
  avg_cost_usd: z.number().nullable(),
  avg_latency_ms: z.number().nullable(),
  findings_by_severity: z.object({
    CRITICAL: z.number().int(),
    WARNING: z.number().int(),
    SUGGESTION: z.number().int(),
  }),
  /** recent runs for a small trend chart (oldest→newest). */
  trend: z.array(StatPoint),
});
export type AgentStats = z.infer<typeof AgentStats>;

// ---------------------------------------------------------------------------
// Cross-session memory curator
// ---------------------------------------------------------------------------

/** A merge the curator performed (or would perform in dry-run). */
export const CuratorMerge = z.object({
  kept_id: z.string(),
  merged_ids: z.array(z.string()),
  content: z.string(),
  similarity: z.number(),
});
export type CuratorMerge = z.infer<typeof CuratorMerge>;

export const CuratorResult = z.object({
  scanned: z.number().int(),
  merges: z.array(CuratorMerge),
  removed: z.number().int(),
  dry_run: z.boolean(),
});
export type CuratorResult = z.infer<typeof CuratorResult>;
