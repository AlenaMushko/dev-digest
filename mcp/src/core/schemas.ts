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
  maxLimit: 100,
  offset: 0,
  detail: 'concise' as 'concise' | 'full',
  conventionsStatus: 'accepted' as 'accepted' | 'pending' | 'all',
} as const;

/** Per-field caps applied before the response budget (chars). */
export const FIELD_CAPS = { title: 200, text: 600, snippet: 300, summary: 1500, minimalTitle: 80 } as const;

// ---- args ----
export const RepoArg = z.string().describe('Repository as "owner/name"; it must already exist in DevDigest');
export const PrArg = z.number().int().positive().describe('Pull request number');
export const DetailArg = z.enum(['concise', 'full']).optional().describe('concise (default) or full');
export const PaginationArgs = {
  limit: z.number().int().min(1).max(DEFAULTS.maxLimit).optional().describe('Page size, 1..100'),
  offset: z.number().int().min(0).optional().describe('Items to skip (use next_offset from the previous page)'),
};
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
  next_offset: z.number().int().nullable(),
});
export type Pagination = z.infer<typeof Pagination>;

export const Truncation = z.object({
  truncated: z.boolean(),
  reason: z.enum(['budget', 'field_cap']).nullable(),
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
  suggestion: z.string().nullable(),
  confidence: z.number(),
  kind: z.string().nullable(),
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
