/**
 * Runtime schemas for the DevDigest API responses this package reads.
 * Deliberately minimal: only the fields we use are required, unknown fields are
 * stripped (zod default). A mismatch becomes `ApiContractError` in the client.
 * Not imported from server/ at runtime — see types.ts for the type-only drift check.
 */
import { z } from 'zod';

export const AgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  provider: z.string().nullish(),
  model: z.string().nullish(),
  enabled: z.boolean(),
});

export const RepoSchema = z.object({
  id: z.string(),
  full_name: z.string(),
});

export const PullSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  title: z.string().nullish(),
  head_sha: z.string().nullish(),
  status: z.string().nullish(),
});

/** A row of GET /pulls/:id/runs (any status). */
export const RunSchema = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  status: z.string().nullable(), // running | done | failed | cancelled
  error: z.string().nullable(),
  duration_ms: z.number().nullable(),
  cost_usd: z.number().nullable(),
  ran_at: z.string().nullable(),
});

/** A row of GET /pulls/:id/runs/active. */
export const ActiveRunSchema = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  ran_at: z.string().nullable(),
});

/** POST /pulls/:id/review → one entry per targeted agent. */
export const StartReviewSchema = z.object({
  runs: z.array(z.object({ run_id: z.string(), agent_id: z.string(), agent_name: z.string() })),
});

export const FindingSchema = z.object({
  id: z.string(),
  severity: z.enum(['CRITICAL', 'WARNING', 'SUGGESTION']),
  category: z.string(),
  title: z.string(),
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  rationale: z.string(),
  suggestion: z.string().nullish(),
  confidence: z.number(),
  kind: z.string().nullish(),
  accepted_at: z.string().nullish(),
  dismissed_at: z.string().nullish(),
});

/** An entry of GET /pulls/:id/reviews (kind 'review' = an agent's pass, 'summary' = PR summary). */
export const ReviewSchema = z.object({
  id: z.string(),
  run_id: z.string().nullable(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  kind: z.enum(['summary', 'review']),
  verdict: z.string(),
  summary: z.string(),
  score: z.number(),
  head_sha: z.string().nullable(),
  created_at: z.string(),
  cost_usd: z.number().nullish(),
  findings: z.array(FindingSchema),
});

export const ConventionEvidenceSchema = z.object({
  path: z.string(),
  line_start: z.number().int(),
  line_end: z.number().int(),
  snippet: z.string(),
});

export const ConventionSchema = z.object({
  id: z.string(),
  rule: z.string(),
  confidence: z.number(),
  accepted: z.boolean(),
  status: z.enum(['pending', 'accepted', 'rejected']).optional(),
  category: z.string().optional(),
  bad_example: z.string().nullish(),
  evidence: z.array(ConventionEvidenceSchema).optional(),
  evidence_path: z.string().nullish(),
  evidence_snippet: z.string().nullish(),
});

/** GET /repos/:id/conventions — `scan: null` means the repo was never scanned. */
export const ConventionsPageSchema = z.object({
  scan: z.object({ at: z.string(), commit_sha: z.string().nullable() }).nullable(),
  candidates: z.array(ConventionSchema),
});

/** GET /repos/:id/pulls/:number/blast-radius — only the fields the tool reads. */
export const BlastRadiusSchema = z.object({
  changed_symbols: z.array(z.object({ name: z.string(), file: z.string(), kind: z.string() })),
  downstream: z.array(
    z.object({
      symbol: z.string(),
      callers: z.array(z.object({ name: z.string(), file: z.string(), line: z.number().int() })),
      callers_total: z.number().int(),
      endpoints_affected: z.array(z.string()),
      crons_affected: z.array(z.string()),
    }),
  ),
  summary: z.string(),
  head_sha: z.string().nullable(),
  index_sha: z.string().nullable(),
  indexed_at: z.string().nullable(),
  degraded: z.boolean(),
  reason: z.string().nullable(),
  stats: z.object({ symbols: z.number().int(), callers: z.number().int(), endpoints: z.number().int(), crons: z.number().int() }),
  truncated: z.boolean(),
});

/** Error envelope returned by the API: { error: { code, message } }. */
export const ApiErrorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
