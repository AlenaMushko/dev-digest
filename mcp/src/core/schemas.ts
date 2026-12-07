/**
 * Zod pieces shared by every tool (args + result building blocks).
 * Args are FLAT raw shapes (no nested objects/arrays) so they can go straight into `registerTool`.
 * Defaults live in DEFAULTS and are applied by handlers/views, not only by the schema, so raw
 * JSON callers get them too.
 */
import { z } from 'zod';

export const SEVERITIES = ['CRITICAL', 'WARNING', 'SUGGESTION'] as const;
export type Severity = (typeof SEVERITIES)[number];
/** Lower rank = more severe. */
export const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 0, WARNING: 1, SUGGESTION: 2 };

/** Single source for every default / bound (schemas, descriptions, handlers, tests). */
export const DEFAULTS = {
  includeDisabled: false,
  minSeverity: 'SUGGESTION' as Severity,
  findingsLimit: 20,
  conventionsLimit: 30,
  blastLimit: 20,
  blastConciseCallers: 10,
  maxLimit: 100,
  offset: 0,
  detail: 'concise' as 'concise' | 'full',
  conventionsStatus: 'accepted' as 'accepted' | 'pending' | 'all',
} as const;

/** Per-field caps applied before the response budget (chars). */
export const FIELD_CAPS = { title: 200, text: 600, snippet: 300, summary: 1500, minimalTitle: 80 } as const;


/**
 * Nullable that survives schema-portability linters. `.nullable()` and `z.union([x, z.null()])` of a
 * plain primitive are squashed by zod-to-json-schema into `type: ["string","null"]`, which clients that
 * map schemas onto a single-`type` dialect (e.g. Gemini) reject. A `z.lazy` wrapper keeps the union from
 * being squashed, so the advertised schema is `anyOf: [{type:X},{type:"null"}]`. Runtime/type are unchanged
 * (`T | null`, explicit null preserved, required-ness decided by the caller's `.optional()`).
 */
export const nullableAnyOf = <T extends z.ZodTypeAny>(schema: T) => z.union([z.lazy(() => schema), z.null()]);

// ---- args ----
/** Two flat, optional args; handlers require EXACTLY ONE (see `resolveRepoRef`). */
export const RepoArgs = {
  repo: z.string().optional().describe('GitHub-style "owner/name", e.g. AlenaMushko/dev-digest. Give this OR repo_id (exactly one); the repo must already exist in DevDigest'),
  repo_id: z.string().optional().describe('DevDigest repository id (UUID), the part after /repos/ in the DevDigest page URL. Give this OR repo (exactly one)'),
};
export const PrArg = z.number().int().positive().describe('Pull request number');
export const DetailArg = z.enum(['concise', 'full']).optional().describe('concise (default) or full');
export const PaginationArgs = {
  limit: z.number().int().min(1).max(DEFAULTS.maxLimit).optional().describe('Page size, 1..100'),
  offset: z.number().int().min(0).optional().describe('Items to skip (use next_offset from the previous page)'),
};
export const SymbolArg = z.string().optional().describe('Only this changed symbol (exact name)');
export const FindingsFilterArgs = {
  min_severity: z.enum(SEVERITIES).optional().describe('Lowest severity to include (default SUGGESTION)'),
};

// ---- results ----
export const RunStatus = z.enum(['done', 'still_running', 'failed', 'cancelled']);
export type RunStatusValue = z.infer<typeof RunStatus>;

export const RunRef = z.object({ repo: z.string(), pr: z.number().int(), run_id: z.string() });

export const Pagination = z.object({
  total: z.number().int(),
  returned: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  has_more: z.boolean(),
  next_offset: nullableAnyOf(z.number().int()),
});
export type Pagination = z.infer<typeof Pagination>;

export const Truncation = z.object({
  truncated: z.boolean(),
  reason: nullableAnyOf(z.enum(['budget', 'field_cap'])),
  omitted_count: z.number().int(),
  budget_chars: z.number().int(),
});
export type Truncation = z.infer<typeof Truncation>;

export const FindingMinimal = z.object({
  id: z.string(),
  severity: z.enum(SEVERITIES),
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  title: z.string(),
});
export const FindingConcise = FindingMinimal.extend({
  category: z.string(),
  state: z.enum(['open', 'accepted', 'dismissed']),
});
export const FindingFull = FindingConcise.extend({
  rationale: z.string(),
  suggestion: nullableAnyOf(z.string()),
  confidence: z.number(),
  kind: nullableAnyOf(z.string()),
});
export const FindingItem = z.union([FindingFull, FindingConcise, FindingMinimal]);
export type FindingItem = z.infer<typeof FindingItem>;

export const ERROR_CODES = [
  'invalid_argument',
  'repo_not_found',
  'pr_not_found',
  'agent_not_found',
  'agent_ambiguous',
  'agent_disabled',
  'run_not_found',
  'run_agent_mismatch',
  'no_review',
  'review_not_found_for_run',
  'start_unconfirmed',
  'not_scanned',
  'api_unreachable',
  'api_error',
  'rate_limited',
  'api_contract_mismatch',
  'cancelled_by_client',
  'not_implemented',
  'internal_error',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorShape = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  /** true only when repeating a READ-ONLY call later can help; never for a paid write. */
  retryable: z.boolean(),
  next: z.string(),
});

// ---- conventions ----
export const ConventionStatusArg = z.enum(['accepted', 'pending', 'all']).optional().describe('accepted (default), pending or all');
export const ConventionEvidenceItem = z.object({
  path: z.string(),
  /** null only when the API gave a path without lines (legacy rows). */
  line_start: nullableAnyOf(z.number().int()),
  line_end: nullableAnyOf(z.number().int()),
  snippet: z.string().optional(),
});
export const ConventionMinimal = z.object({ id: z.string(), rule: z.string() });
export const ConventionConcise = ConventionMinimal.extend({
  status: z.enum(['pending', 'accepted', 'rejected']),
  category: nullableAnyOf(z.string()),
  confidence: z.number(),
  evidence: z.array(ConventionEvidenceItem),
});
export const ConventionFull = ConventionConcise.extend({ bad_example: nullableAnyOf(z.string()) });
export const ConventionItem = z.union([ConventionFull, ConventionConcise, ConventionMinimal]);
export type ConventionItem = z.infer<typeof ConventionItem>;

// ---- advertised output schemas (ONE flat object per tool; the error variant is always inside) ----
const ErrorField = ErrorShape.optional();

export const ListAgentsOutput = z.object({
  status: z.enum(['ok', 'error']),
  agents: z.array(z.object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    description: nullableAnyOf(z.string()),
    model: nullableAnyOf(z.string()),
    provider: nullableAnyOf(z.string()),
  })).optional(),
  total: z.number().int().optional(),
  next: z.string().optional(),
  error: ErrorField,
});

export const ConventionsOutput = z.object({
  status: z.enum(['ok', 'error']),
  repo: z.string().optional(),
  scan: nullableAnyOf(z.object({ at: z.string(), commit_sha: nullableAnyOf(z.string()) })).optional(),
  filter: ConventionStatusArg,
  conventions: z.array(ConventionItem).optional(),
  pagination: Pagination.optional(),
  truncation: Truncation.optional(),
  next: z.string().optional(),
  error: ErrorField,
});

/** run_agent_on_pr + get_findings. Per-status fields are optional here; the strict per-status
 *  shapes are enforced by the handlers' return types and the tests. */
export const RunOutput = z.object({
  status: z.enum(['done', 'still_running', 'failed', 'cancelled', 'error']),
  repo: z.string().optional(),
  pr: z.number().int().optional(),
  run_id: nullableAnyOf(z.string()).optional(),
  origin: z.enum(['created', 'joined']).optional(),
  recovered: z.boolean().optional(),
  active_run_id: z.string().optional(),
  agent: z.object({ id: nullableAnyOf(z.string()), name: nullableAnyOf(z.string()) }).optional(),
  verdict: z.string().optional(),
  score: z.number().optional(),
  created_at: z.string().optional(),
  outdated: z.boolean().optional(),
  summary: z.string().optional(),
  duration_ms: nullableAnyOf(z.number()).optional(),
  cost_usd: nullableAnyOf(z.number()).optional(),
  findings: z.array(FindingItem).optional(),
  pagination: Pagination.optional(),
  truncation: Truncation.optional(),
  waited_seconds: z.number().optional(),
  poll_after_seconds: z.number().optional(),
  error_message: nullableAnyOf(z.string()).optional(),
  next: z.string().optional(),
  error: ErrorField,
});

// ---- blast radius ----
export const BlastCaller = z.object({ name: z.string(), file: z.string(), line: z.number().int() });
export const BlastSymbol = z.object({
  name: z.string(),
  /** Distinct callers before ANY cap (index cap or concise cap). */
  callers_total: z.number().int(),
  callers: z.array(BlastCaller),
  endpoints: z.array(z.string()),
  crons: z.array(z.string()),
});
export type BlastSymbol = z.infer<typeof BlastSymbol>;
const BlastDegradedReason = z.enum(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data']);

export const BlastOutput = z.object({
  status: z.enum(['ok', 'error']),
  repo: z.string().optional(),
  pr: z.number().int().optional(),
  /** Revision of the PR's changed-file list; null = unproven. */
  head_sha: nullableAnyOf(z.string()).optional(),
  /** Index snapshot the callers come from (their lines are valid at THIS sha); null = unknown. */
  index_sha: nullableAnyOf(z.string()).optional(),
  indexed_at: nullableAnyOf(z.string()).optional(),
  /** true = the index is incomplete/unavailable; `reason` says why. Empty `symbols` is only "no callers" when false. */
  degraded: z.boolean().optional(),
  reason: nullableAnyOf(BlastDegradedReason).optional(),
  stats: z.object({ symbols: z.number().int(), callers: z.number().int(), endpoints: z.number().int(), crons: z.number().int() }).optional(),
  /** repo-intel per-symbol caller cap was hit (distinct from `truncation`, the response budget). */
  index_cap_hit: z.boolean().optional(),
  summary: z.string().optional(),
  symbols: z.array(BlastSymbol).optional(),
  /** `detail=full` only: every indexed symbol declared in the changed files. */
  changed_symbols: z.array(z.object({ name: z.string(), file: z.string(), kind: z.string() })).optional(),
  pagination: Pagination.optional(),
  truncation: Truncation.optional(),
  next: z.string().optional(),
  error: ErrorField,
});
