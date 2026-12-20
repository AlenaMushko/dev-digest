import { z } from 'zod';
import { Verdict, Finding } from './findings.js';
import { EvalRun, EvalOwnerKind, Conformance, Provider, CiFailOn } from './knowledge.js';

/**
 * A4 — Eval / CI / Compose / Conformance API contracts (L06).
 *
 * These EXTEND the barrel; they do not modify existing contract files. The base
 * `EvalRun`, `EvalCase`, `EvalOwnerKind`, `Conformance` live in `knowledge.ts`;
 * here we add the *API-facing* request/response shapes (records persisted in
 * `eval_runs`, `composed_reviews`, `ci_installations`, `ci_runs`,
 * `conformance_checks`) plus the eval-dashboard aggregate.
 */

// ===========================================================================
// Eval — case input + persisted run record + dashboard
// ===========================================================================

/** Create/update payload for an eval case (id + owner resolved by the route). */
export const EvalCaseInput = z.object({
  owner_kind: EvalOwnerKind,
  owner_id: z.string(),
  name: z.string().min(1),
  input_diff: z.string().default(''),
  input_files: z.unknown().nullish(),
  input_meta: z.unknown().nullish(),
  expected_output: z.unknown(),
  notes: z.string().nullish(),
});
export type EvalCaseInput = z.infer<typeof EvalCaseInput>;

/** A persisted eval run row (one execution of a case), returned by the API. */
export const EvalRunRecord = z.object({
  id: z.string(),
  case_id: z.string(),
  case_name: z.string().nullish(),
  ran_at: z.string(),
  actual_output: z.unknown(),
  pass: z.boolean().nullable(),
  recall: z.number().nullable(),
  precision: z.number().nullable(),
  citation_accuracy: z.number().nullable(),
  duration_ms: z.number().int().nullable(),
  cost_usd: z.number().nullable(),
});
export type EvalRunRecord = z.infer<typeof EvalRunRecord>;

/** Result of running a single case: the metrics (EvalRun) + the persisted row id. */
export const EvalRunResult = z.object({
  run_id: z.string(),
  case_id: z.string(),
  result: EvalRun,
});
export type EvalRunResult = z.infer<typeof EvalRunResult>;

/** One point on the dashboard trend (per run, chronological). */
export const EvalTrendPoint = z.object({
  ran_at: z.string(),
  recall: z.number(),
  precision: z.number(),
  citation_accuracy: z.number(),
  pass_rate: z.number(),
  cost_usd: z.number().nullable(),
});
export type EvalTrendPoint = z.infer<typeof EvalTrendPoint>;

/** Aggregate dashboard for an owner (agent/skill) or the whole workspace. */
export const EvalDashboard = z.object({
  owner_kind: EvalOwnerKind.nullable(),
  owner_id: z.string().nullable(),
  cases_total: z.number().int(),
  current: z.object({
    recall: z.number(),
    precision: z.number(),
    citation_accuracy: z.number(),
    traces_passed: z.number().int(),
    traces_total: z.number().int(),
    cost_usd: z.number().nullable(),
  }),
  delta: z.object({
    recall: z.number(),
    precision: z.number(),
    citation_accuracy: z.number(),
  }),
  trend: z.array(EvalTrendPoint),
  recent_runs: z.array(EvalRunRecord),
  alert: z.string().nullable(),
});
export type EvalDashboard = z.infer<typeof EvalDashboard>;

// ===========================================================================
// Compose Review
// ===========================================================================

export const ComposeReviewInput = z.object({
  /** Finding ids to fold into the draft (optional — body may be hand-written). */
  finding_ids: z.array(z.string()).default([]),
  /** Editable markdown body. If omitted, the server composes one from findings. */
  body: z.string().nullish(),
  verdict: Verdict.default('comment'),
  /** When true, attach selected findings as inline comments (path+line+body). */
  inline_comments: z.boolean().default(false),
});
export type ComposeReviewInput = z.infer<typeof ComposeReviewInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type ComposeReviewInputBody = z.input<typeof ComposeReviewInput>;

/** A persisted composed review (mirrors the `composed_reviews` row). */
export const ComposedReview = z.object({
  id: z.string(),
  pr_id: z.string(),
  body: z.string(),
  verdict: Verdict.nullable(),
  posted_at: z.string().nullable(),
  github_review_id: z.string().nullable(),
});
export type ComposedReview = z.infer<typeof ComposedReview>;

/** A preview (no GitHub side-effect) of what would be posted. */
export const ComposeReviewPreview = z.object({
  body: z.string(),
  verdict: Verdict,
  inline_comments: z.array(
    z.object({ path: z.string(), line: z.number().int(), body: z.string() }),
  ),
});
export type ComposeReviewPreview = z.infer<typeof ComposeReviewPreview>;

// ===========================================================================
// Export-to-CI + CI Runs
// ===========================================================================

export const CiTarget = z.enum(['gha', 'circle', 'jenkins', 'cli']);
export type CiTarget = z.infer<typeof CiTarget>;

/** One generated file in the CI bundle (path + editable contents). */
export const CiFile = z.object({
  path: z.string(),
  contents: z.string(),
  editable: z.boolean().default(true),
});
export type CiFile = z.infer<typeof CiFile>;

/**
 * AgentManifest — the agent contract shared by the studio and the CI runner.
 *
 * The studio (`CiService.agentYaml`) WRITES this shape to
 * `.devdigest/agents/<slug>.yaml`; the agent-runner READS it. Keeping one Zod
 * schema for both ends guarantees the formats never drift. `skills` are slugs
 * resolved to `.devdigest/skills/<slug>.md`.
 */
export const AgentManifest = z.object({
  name: z.string().min(1),
  provider: Provider.default('openrouter'),
  model: z.string().min(1),
  system_prompt: z.string(),
  // Tolerate both a missing key and an explicit `null` (YAML `skills:` with no
  // value parses to null, which `.default([])` does NOT catch) — normalize both
  // to an empty array so manifests without skills validate cleanly.
  skills: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
  strategy: z.enum(['auto', 'single-pass', 'map-reduce']).default('auto'),
  // CI gate policy (see CiFailOn) — when the posted review should BLOCK
  // (REQUEST_CHANGES + fail the check) vs just comment. Default: block on critical.
  ci_fail_on: CiFailOn.default('critical'),
});
export type AgentManifest = z.infer<typeof AgentManifest>;
/** Caller-facing input type — `.default()` fields stay optional. */
export type AgentManifestInput = z.input<typeof AgentManifest>;

/** Where the review result is posted (workflow `post_as`). */
export const CiPostAs = z.enum(['github_review', 'pr_comment', 'none']);
export type CiPostAs = z.infer<typeof CiPostAs>;

/** Request body for `POST /agents/:id/export-ci` (also preflight, preview, zip, update). */
export const CiExportInput = z.object({
  repo: z.string().min(1), // "owner/name"
  target: CiTarget.default('gha'),
  /** "open_pr" opens a PR with the files; "files" just returns/persists them. */
  action: z.enum(['open_pr', 'files']).default('open_pr'),
  post_as: CiPostAs.default('github_review'),
  triggers: z.array(z.string()).default(['opened', 'synchronize', 'reopened']),
  base: z.string().default('main'),
  /** Hand-edited final workflow text; null = use the generated workflow. */
  workflow_yaml: z.string().nullable().default(null),
  /** Fingerprint of the previewed snapshot; a mismatch answers 409 snapshot_stale. */
  expected_fingerprint: z.string().nullable().default(null),
  /** Replace another agent's installation of the same repository. */
  confirm_replace: z.boolean().default(false),
  /** Reuse an existing `devdigest/ci` branch that holds foreign commits. */
  confirm_branch_reuse: z.boolean().default(false),
});
export type CiExportInput = z.infer<typeof CiExportInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type CiExportInputBody = z.input<typeof CiExportInput>;

/** Installation lifecycle (spec R4). */
export const CiInstallationStatus = z.enum([
  'pending_pr',
  'manual',
  'active',
  'outdated',
  'drifted',
  'error',
  'replaced',
]);
export type CiInstallationStatus = z.infer<typeof CiInstallationStatus>;

/** Factual CI execution status of one run (`agent_runs.status` for CI rows). */
export const CiExecutionStatus = z.enum(['completed', 'failed', 'skipped']);
export type CiExecutionStatus = z.infer<typeof CiExecutionStatus>;

/** Policy verdict of a completed run; `null` everywhere else (never a guess). */
export const CiVerdict = z.enum(['pass', 'fail']);
export type CiVerdict = z.infer<typeof CiVerdict>;

export const CiPublishStatus = z.enum(['posted', 'fallback_comment', 'not_posted', 'failed']);
export type CiPublishStatus = z.infer<typeof CiPublishStatus>;

export const CiAttribution = z.enum(['confirmed', 'unattributed']);
export type CiAttribution = z.infer<typeof CiAttribution>;

/** A persisted CI installation (mirrors `ci_installations`). */
export const CiInstallation = z.object({
  id: z.string(),
  agent_id: z.string(),
  repo: z.string(),
  target_type: CiTarget,
  installed_at: z.string(),
  /** null on legacy rows written before the lifecycle existed. */
  status: CiInstallationStatus.nullable(),
  base_branch: z.string().nullable(),
  branch: z.string().nullable(),
  pr_number: z.number().int().nullable(),
  pr_url: z.string().nullable(),
  last_commit_sha: z.string().nullable(),
  post_as: CiPostAs.nullable(),
  triggers: z.array(z.string()).nullable(),
  agent_slug: z.string().nullable(),
  agent_version: z.number().int().nullable(),
  workflow_format_version: z.number().int().nullable(),
  exported_fingerprint: z.string().nullable(),
  applied_fingerprint: z.string().nullable(),
  activated_at: z.string().nullable(),
  superseded_at: z.string().nullable(),
  last_sync_at: z.string().nullable(),
  last_sync_error_code: z.string().nullable(),
  last_sync_error_at: z.string().nullable(),
  error_code: z.string().nullable(),
  last_run_status: CiExecutionStatus.nullable(),
  last_run_at: z.string().nullable(),
});
export type CiInstallation = z.infer<typeof CiInstallation>;

/** Response of `POST /agents/:id/export-ci`. */
export const CiExport = z.object({
  installation: CiInstallation,
  files: z.array(CiFile),
  pr_url: z.string().nullable(),
  pr_number: z.number().int().nullable(),
  fingerprint: z.string(),
  /** Recorded paths removed from the branch in the same commit. */
  deleted_paths: z.array(z.string()),
});
export type CiExport = z.infer<typeof CiExport>;

/** Response of `POST /agents/:id/export-ci/preview` (no side effects). */
export const CiExportPreview = z.object({
  files: z.array(CiFile),
  fingerprint: z.string(),
  workflow_format_version: z.number().int(),
  /** Recorded paths a ZIP install must delete by hand (ZIP exports delete nothing). */
  obsolete_paths: z.array(z.string()),
});
export type CiExportPreview = z.infer<typeof CiExportPreview>;

/** Result of one preflight check. `unknown` = GitHub did not answer conclusively. */
export const CiCheckState = z.enum(['ok', 'missing', 'unknown']);
export type CiCheckState = z.infer<typeof CiCheckState>;

export const CiSecretState = z.enum(['configured', 'missing', 'unknown']);
export type CiSecretState = z.infer<typeof CiSecretState>;

/** Response of `POST /agents/:id/ci/preflight`. */
export const CiPreflight = z.object({
  repo: z.string(),
  default_branch: z.string().nullable(),
  /** `provider_unsupported` when the runner cannot use the agent's provider. */
  error_code: z.string().nullable(),
  checks: z.object({
    pat_present: CiCheckState,
    repo_readable: CiCheckState,
    branch_write: CiCheckState,
    workflow_write: CiCheckState,
    pr_create: CiCheckState,
    actions_read: CiCheckState,
  }),
  /** False when the PR install must be disabled; the ZIP stays available. */
  can_open_pr: z.boolean(),
  blocked_reason: z.string().nullable(),
  /** Expected repository secrets (provider key only; empty for unsupported providers). */
  secrets: z.array(z.object({ name: z.string(), state: CiSecretState })),
  existing_installation: z
    .object({
      id: z.string(),
      agent_id: z.string(),
      agent_name: z.string().nullable(),
      status: CiInstallationStatus.nullable(),
    })
    .nullable(),
  branch: z
    .object({
      exists: z.boolean(),
      head_sha: z.string().nullable(),
      open_pr_number: z.number().int().nullable(),
    })
    .nullable(),
});
export type CiPreflight = z.infer<typeof CiPreflight>;

/** Response of `POST /agents/:id/ci/update` — one entry per non-replaced installation. */
export const CiUpdateResult = z.object({
  results: z.array(
    z.object({
      installation_id: z.string(),
      repo: z.string(),
      ok: z.boolean(),
      status: CiInstallationStatus.nullable(),
      pr_url: z.string().nullable(),
      error_code: z.string().nullable(),
      message: z.string().nullable(),
    }),
  ),
  updated: z.number().int(),
  total: z.number().int(),
});
export type CiUpdateResult = z.infer<typeof CiUpdateResult>;

export const CiSyncState = z.enum(['idle', 'in_progress', 'rate_limited', 'error']);
export type CiSyncState = z.infer<typeof CiSyncState>;

/** Response of `POST /ci/sync` and `GET /ci/sync`. */
export const CiSyncStatus = z.object({
  status: CiSyncState,
  last_success_at: z.string().nullable(),
  last_error_at: z.string().nullable(),
  reset_at: z.string().nullable(),
  error_code: z.string().nullable(),
});
export type CiSyncStatus = z.infer<typeof CiSyncStatus>;

export const CiRunStatus = z.enum(['succeeded', 'failed', 'no_findings', 'running']);
export type CiRunStatus = z.infer<typeof CiRunStatus>;

/** A CI run row (mirrors `ci_runs` + its `agent_runs` row) — ingested from Actions artifacts. */
export const CiRun = z.object({
  id: z.string(),
  ci_installation_id: z.string().nullable(),
  pr_number: z.number().int().nullable(),
  ran_at: z.string().nullable(),
  status: z.string().nullable(),
  findings_count: z.number().int().nullable(),
  cost_usd: z.number().nullable(),
  github_url: z.string().nullable(),
  source: z.string().nullable(),
  agent: z.string().nullish(),
  duration_s: z.number().nullish(),
  agent_run_id: z.string().nullable(),
  repo_full_name: z.string().nullable(),
  workflow_run_id: z.number().int().nullable(),
  run_attempt: z.number().int().nullable(),
  head_sha: z.string().nullable(),
  base_sha: z.string().nullable(),
  execution_status: CiExecutionStatus.nullable(),
  verdict: CiVerdict.nullable(),
  review_event: Verdict.nullable(),
  review_event_fallback: z.boolean().nullable(),
  publish_status: CiPublishStatus.nullable(),
  publish_error: z.string().nullable(),
  error_code: z.string().nullable(),
  attribution: CiAttribution.nullable(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  agent_slug: z.string().nullable(),
  /** True when the attributed agent no longer exists (UI shows "<name> (deleted)"). */
  agent_deleted: z.boolean(),
});
export type CiRun = z.infer<typeof CiRun>;

/** Response of `GET /agents/:id/ci` (D7). */
export const AgentCiOverview = z.object({
  installations: z.array(CiInstallation),
  runs: z.array(CiRun),
});
export type AgentCiOverview = z.infer<typeof AgentCiOverview>;

/**
 * The artifact uploaded by the CI runner (`devdigest-result.json`, schema version 1).
 * Max 64 KiB (enforced by the reader). Validation is one flow (spec R6 / AC-77):
 * `verdict` is set exactly when `execution_status` is `completed`, and `error_code`
 * is set exactly when it is not.
 */
export const CiResultArtifact = z
  .object({
    schema_version: z.literal(1),
    execution_status: CiExecutionStatus,
    verdict: CiVerdict.nullable(),
    error_code: z.string().nullable(),
    findings_count: z.number().int().nullable(),
    critical: z.number().int().nullable(),
    warning: z.number().int().nullable(),
    suggestion: z.number().int().nullable(),
    blockers: z.number().int().nullable(),
    cost_usd: z.number().nullable(),
    duration_ms: z.number().int().nullable(),
    review_event: Verdict.nullable(),
    review_event_fallback: z.boolean(),
    publish_status: CiPublishStatus,
    publish_error: z.string().nullable(),
    repository: z.string(),
    repository_id: z.number().int(),
    pr_number: z.number().int().nullable(),
    head_sha: z.string().nullable(),
    base_sha: z.string().nullable(),
    workflow_run_id: z.number().int(),
    run_attempt: z.number().int(),
    agent: z.string(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    config_fingerprint: z.string().nullable(),
    runner_version: z.string(),
  })
  .superRefine((a, ctx) => {
    const completed = a.execution_status === 'completed';
    if (completed !== (a.verdict !== null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['verdict'],
        message: 'verdict must be set exactly when execution_status is completed',
      });
    }
    if (completed !== (a.error_code === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['error_code'],
        message: 'error_code must be set exactly when execution_status is not completed',
      });
    }
  });
export type CiResultArtifact = z.infer<typeof CiResultArtifact>;

// ===========================================================================
// Conformance (PRD ↔ PR) — API record (the analysis shape is `Conformance`)
// ===========================================================================

/** Request body for `POST /pulls/:id/conformance`. */
export const ConformanceInput = z.object({
  /** Spec path/id to compare against; if omitted, the first available spec. */
  spec: z.string().nullish(),
  provider: z.enum(['openai', 'anthropic', 'openrouter']).nullish(),
  model: z.string().nullish(),
});
export type ConformanceInput = z.infer<typeof ConformanceInput>;

/** A persisted conformance check (mirrors `conformance_checks` + the report). */
export const ConformanceReport = z.object({
  id: z.string(),
  pr_id: z.string(),
  report: Conformance,
});
export type ConformanceReport = z.infer<typeof ConformanceReport>;

// ===========================================================================
// Hooks (Secret-Leak + Phantom-API detectors) — emit grounding-exempt findings
// ===========================================================================

export const HookKind = z.enum(['secret_leak', 'phantom']);
export type HookKind = z.infer<typeof HookKind>;

/** Result of running the built-in detectors over a PR. */
export const HookScanResult = z.object({
  pr_id: z.string(),
  review_id: z.string().nullable(),
  findings: z.array(Finding),
});
export type HookScanResult = z.infer<typeof HookScanResult>;
