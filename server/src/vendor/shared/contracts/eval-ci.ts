import { z } from 'zod';
import { Verdict, Finding, Severity, FindingCategory } from './findings.js';
import { EvalOwnerKind, Conformance, Provider, CiFailOn } from './knowledge.js';

/**
 * A4 — Eval / CI / Compose / Conformance API contracts (L06).
 *
 * These EXTEND the barrel; they do not modify existing contract files. The base
 * `EvalOwnerKind`, `Conformance` live in `knowledge.ts`; here we add the
 * *API-facing* request/response shapes (records persisted in `eval_cases`,
 * `eval_runs`, `eval_run_results`, `composed_reviews`, `ci_installations`,
 * `ci_runs`, `conformance_checks`) plus the eval history / compare / dashboard.
 */

// ===========================================================================
// Eval — gold-set cases, frozen-snapshot runs, history / compare / dashboard
// ===========================================================================

export const ExpectKind = z.enum(['must_find', 'must_not_flag']);
export type ExpectKind = z.infer<typeof ExpectKind>;

/**
 * One expectation of a case's `expected_output` (AC-4). `expect` defaults to
 * `must_find`; `end_line` defaults to `start_line` (consumers use
 * `end_line ?? start_line`) and must be >= `start_line`.
 */
export const ExpectationSchema = z
  .object({
    expect: ExpectKind.default('must_find'),
    file: z.string().min(1),
    start_line: z.number().int().min(1),
    end_line: z.number().int().min(1).optional(),
    severity: Severity.optional(),
    category: FindingCategory.optional(),
    title: z.string().optional(),
  })
  .refine((e) => e.end_line === undefined || e.end_line >= e.start_line, {
    message: 'end_line must be >= start_line',
    path: ['end_line'],
  });
export type Expectation = z.infer<typeof ExpectationSchema>;

/** Per-class redaction counts returned by drafts and saves (AC-48). */
export const EvalRedactions = z.record(z.string(), z.number().int());
export type EvalRedactions = z.infer<typeof EvalRedactions>;

/** PR context stored with a case; only text fields, redacted on save. */
export const EvalInputMeta = z
  .object({ pr_title: z.string().nullish(), pr_body: z.string().nullish() })
  .passthrough();
export type EvalInputMeta = z.infer<typeof EvalInputMeta>;

/** `input_files` entry: stored and shown only, never sent to the model (AC-12). */
export const EvalInputFile = z.object({ path: z.string(), content: z.string() });
export type EvalInputFile = z.infer<typeof EvalInputFile>;

/** Create/update payload for an eval case (owner = the agent in the route). */
export const EvalCaseInput = z.object({
  name: z.string().min(1).max(120),
  input_diff: z.string(),
  input_files: z.array(EvalInputFile).nullable().default(null),
  input_meta: EvalInputMeta.nullable().default(null),
  expected_output: z.array(ExpectationSchema).max(100),
  notes: z.string().nullish(),
  source_finding_id: z.string().nullish(),
  /** Finding-made cases only: the user confirmed a stale diff (AC-15). */
  confirm_stale: z.boolean().optional(),
});
export type EvalCaseInput = z.infer<typeof EvalCaseInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type EvalCaseInputBody = z.input<typeof EvalCaseInput>;

/** A persisted eval case (mirrors `eval_cases`). */
export const EvalCase = z.object({
  id: z.string(),
  owner_kind: EvalOwnerKind,
  owner_id: z.string(),
  name: z.string(),
  input_diff: z.string(),
  input_files: z.array(EvalInputFile).nullable(),
  input_meta: EvalInputMeta.nullable(),
  expected_output: z.array(ExpectationSchema),
  notes: z.string().nullable(),
  source_finding_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type EvalCase = z.infer<typeof EvalCase>;

/** Response of case create/update: the case plus what redaction masked. */
export const EvalCaseSaved = z.object({ case: EvalCase, redactions: EvalRedactions });
export type EvalCaseSaved = z.infer<typeof EvalCaseSaved>;

export const EvalCaseResultStatus = z.enum(['pass', 'fail', 'error']);
export type EvalCaseResultStatus = z.infer<typeof EvalCaseResultStatus>;

/** Evals-tab list row: the case plus the result of the latest run that included it (AC-36). */
export const EvalCaseListItem = EvalCase.extend({
  last_result: z
    .object({
      run_id: z.string(),
      status: EvalCaseResultStatus,
      expected: z.number().int(),
      got: z.number().int(),
      duration_ms: z.number().int().nullable(),
      cost_usd: z.number().nullable(),
    })
    .nullable(),
});
export type EvalCaseListItem = z.infer<typeof EvalCaseListItem>;

/** Unsaved draft built from a finding (AC-9, AC-10); nothing is persisted. */
export const EvalCaseDraft = z.object({
  name: z.string(),
  input_diff: z.string(),
  input_files: z.array(EvalInputFile).nullable(),
  input_meta: EvalInputMeta.nullable(),
  expected_output: z.array(ExpectationSchema),
  stale_diff: z.boolean(),
  existing_case_id: z.string().nullable(),
  redactions: EvalRedactions,
});
export type EvalCaseDraft = z.infer<typeof EvalCaseDraft>;

export const EvalRunStatus = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type EvalRunStatus = z.infer<typeof EvalRunStatus>;
export const EvalRunScope = z.enum(['all', 'case']);
export type EvalRunScope = z.infer<typeof EvalRunScope>;

/** Scalar summary of a run (AC-21). Hashes are never exposed; 8-char prefixes are. */
export const EvalRunSummary = z.object({
  id: z.string(),
  agent_id: z.string(),
  scope: EvalRunScope,
  status: EvalRunStatus,
  provider: z.string(),
  model: z.string(),
  agent_version: z.number().int(),
  dataset_version: z.string(),
  config_version: z.string(),
  cases_total: z.number().int(),
  /** Cases with a stored result so far (progress `done/total`, AC-38). */
  cases_done: z.number().int(),
  cases_passed: z.number().int(),
  errored_cases: z.number().int(),
  recall: z.number().nullable(),
  precision: z.number().nullable(),
  grounding_pass_rate: z.number().nullable(),
  invalid_citations: z.number().int(),
  tp: z.number().int(),
  fp: z.number().int(),
  fn: z.number().int(),
  cost_usd: z.number().nullable(),
  tokens_in: z.number().int(),
  tokens_out: z.number().int(),
  duration_ms: z.number().int().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});
export type EvalRunSummary = z.infer<typeof EvalRunSummary>;

/** Frozen effective configuration of a run (AC-17). */
export const EvalAgentConfig = z.object({
  provider: z.string(),
  model: z.string(),
  system_prompt: z.string(),
  output_schema: z.unknown().nullable(),
  strategy: z.enum(['auto', 'single-pass', 'map-reduce']),
  /** Ordered skill prompt blocks with full content, as `loadPromptSkills` returns them. */
  skills: z.array(z.object({ name: z.string(), version: z.number().int(), body: z.string() })),
});
export type EvalAgentConfig = z.infer<typeof EvalAgentConfig>;

/** Result of one case inside a run (`eval_run_results`). */
export const EvalRunResult = z.object({
  case_id: z.string(),
  name: z.string(),
  status: EvalCaseResultStatus,
  findings: z.array(Finding),
  dropped: z.array(z.object({ finding: Finding, reason: z.string() })),
  tp: z.number().int(),
  fp: z.number().int(),
  fn: z.number().int(),
  invalid_citations: z.number().int(),
  expected: z.number().int(),
  got: z.number().int(),
  pass: z.boolean(),
  duration_ms: z.number().int().nullable(),
  tokens_in: z.number().int(),
  tokens_out: z.number().int(),
  cost_usd: z.number().nullable(),
  error: z.string().nullable(),
});
export type EvalRunResult = z.infer<typeof EvalRunResult>;

/** Full run: summary + config snapshot + per-case results (`GET /eval-runs/:id`). */
export const EvalRunDetail = EvalRunSummary.extend({
  agent_config: EvalAgentConfig,
  results: z.array(EvalRunResult),
});
export type EvalRunDetail = z.infer<typeof EvalRunDetail>;

/** `POST /agents/:id/eval-runs` body (AC-16). */
export const EvalRunStartInput = z.object({ case_id: z.string().optional() });
export type EvalRunStartInput = z.infer<typeof EvalRunStartInput>;

export const EvalRunStartResponse = z.object({ run_id: z.string(), status: EvalRunStatus });
export type EvalRunStartResponse = z.infer<typeof EvalRunStartResponse>;

export const EvalMetricName = z.enum(['recall', 'precision', 'grounding_pass_rate']);
export type EvalMetricName = z.infer<typeof EvalMetricName>;

export const EvalMetricDeltas = z.object({
  recall: z.number().nullable(),
  precision: z.number().nullable(),
  grounding_pass_rate: z.number().nullable(),
});
export type EvalMetricDeltas = z.infer<typeof EvalMetricDeltas>;

export const EvalCompareWarning = z.enum([
  'dataset_mismatch',
  'scope_mismatch',
  'errors_in_a',
  'errors_in_b',
]);
export type EvalCompareWarning = z.infer<typeof EvalCompareWarning>;

export const EvalCompareCaseStatus = z.enum(['pass', 'fail', 'error', 'absent']);
export type EvalCompareCaseStatus = z.infer<typeof EvalCompareCaseStatus>;

/** Side-by-side of two runs (AC-33). Deltas are `b - a`, returned even with warnings. */
export const EvalCompare = z.object({
  a: EvalRunSummary,
  b: EvalRunSummary,
  a_config: EvalAgentConfig,
  b_config: EvalAgentConfig,
  config_changed: z.boolean(),
  deltas: EvalMetricDeltas.extend({
    invalid_citations: z.number().int(),
    cost_usd: z.number().nullable(),
  }),
  per_case: z.array(
    z.object({
      case_id: z.string(),
      name: z.string(),
      a: EvalCompareCaseStatus,
      b: EvalCompareCaseStatus,
    }),
  ),
  warnings: z.array(EvalCompareWarning),
});
export type EvalCompare = z.infer<typeof EvalCompare>;

/** Reason an automatic delta / alert is not computed (AC-32, AC-50). */
export const EvalDeltaReason = z.enum(['dataset_changed', 'errors', 'no_previous']);
export type EvalDeltaReason = z.infer<typeof EvalDeltaReason>;

export const EvalAlert = z.object({ metrics: z.array(EvalMetricName), text: z.string() });
export type EvalAlert = z.infer<typeof EvalAlert>;

/** One point of the dashboard trend (succeeded `scope='all'` runs, chronological). */
export const EvalTrendPoint = z.object({
  run_id: z.string(),
  ran_at: z.string(),
  agent_version: z.number().int(),
  recall: z.number().nullable(),
  precision: z.number().nullable(),
  grounding_pass_rate: z.number().nullable(),
});
export type EvalTrendPoint = z.infer<typeof EvalTrendPoint>;

/** `GET /eval/dashboard?agent_id=` — single-agent dashboard (design 10). */
export const EvalDashboardAgent = z.object({
  kind: z.literal('agent'),
  agent_id: z.string(),
  agent_name: z.string(),
  cases_total: z.number().int(),
  current: EvalRunSummary.nullable(),
  /** `null` unless the latest run is comparable with the previous one (AC-50). */
  delta: EvalMetricDeltas.nullable(),
  delta_reason: EvalDeltaReason.nullable(),
  alert: EvalAlert.nullable(),
  trend: z.array(EvalTrendPoint),
  recent_runs: z.array(EvalRunSummary),
});
export type EvalDashboardAgent = z.infer<typeof EvalDashboardAgent>;

/** One agent row of the all-agents dashboard (design 11, without Run all agents). */
export const EvalDashboardRow = z.object({
  agent_id: z.string(),
  agent_name: z.string(),
  model: z.string().nullable(),
  cases_total: z.number().int(),
  last_run: EvalRunSummary.nullable(),
  delta: EvalMetricDeltas.nullable(),
  delta_reason: EvalDeltaReason.nullable(),
  trend: z.array(EvalTrendPoint),
});
export type EvalDashboardRow = z.infer<typeof EvalDashboardRow>;

export const EvalDashboardAll = z.object({
  kind: z.literal('all'),
  agents: z.array(EvalDashboardRow),
  recent_runs: z.array(EvalRunSummary.extend({ agent_name: z.string() })),
});
export type EvalDashboardAll = z.infer<typeof EvalDashboardAll>;

export const EvalDashboard = z.discriminatedUnion('kind', [EvalDashboardAgent, EvalDashboardAll]);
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

/** Request body for `POST /agents/:id/export-ci`. */
export const CiExportInput = z.object({
  repo: z.string().min(1), // "owner/name"
  target: CiTarget.default('gha'),
  /** "open_pr" opens a PR with the files; "files" just returns/persists them. */
  action: z.enum(['open_pr', 'files']).default('open_pr'),
  post_as: z.enum(['github_review', 'pr_comment', 'none']).default('github_review'),
  triggers: z.array(z.string()).default(['opened', 'synchronize', 'reopened']),
  base: z.string().default('main'),
});
export type CiExportInput = z.infer<typeof CiExportInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type CiExportInputBody = z.input<typeof CiExportInput>;

/** A persisted CI installation (mirrors `ci_installations`). */
export const CiInstallation = z.object({
  id: z.string(),
  agent_id: z.string(),
  repo: z.string(),
  target_type: CiTarget,
  installed_at: z.string(),
});
export type CiInstallation = z.infer<typeof CiInstallation>;

/** Response of `POST /agents/:id/export-ci`. */
export const CiExport = z.object({
  installation: CiInstallation,
  files: z.array(CiFile),
  pr_url: z.string().nullable(),
});
export type CiExport = z.infer<typeof CiExport>;

export const CiRunStatus = z.enum(['succeeded', 'failed', 'no_findings', 'running']);
export type CiRunStatus = z.infer<typeof CiRunStatus>;

/** A CI run row (mirrors `ci_runs`) — ingested from GitHub Actions artifacts. */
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
});
export type CiRun = z.infer<typeof CiRun>;

/**
 * The artifact shape uploaded by the CI action (`devdigest-result.json`).
 * Ingested back on refresh to populate `ci_runs` (L06).
 */
export const CiResultArtifact = z.object({
  findings_count: z.number().int(),
  critical: z.number().int().nullish(),
  warning: z.number().int().nullish(),
  suggestion: z.number().int().nullish(),
  cost_usd: z.number().nullable(),
  duration_ms: z.number().int().nullish(),
  agent: z.string(),
  version: z.string().nullish(),
  pr_number: z.number().int().nullish(),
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
