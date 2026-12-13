import type {
  EvalAlert,
  EvalCaseDraft,
  EvalCompare,
  EvalDashboardAgent,
  EvalDeltaReason,
  EvalInputMeta,
  EvalRunDetail,
  EvalRunSummary,
  EvalTrendPoint,
  Severity,
  FindingCategory,
} from '@devdigest/shared';
import { ALERT_DROP_THRESHOLD, MAX_NAME_CHARS } from '../constants.js';
import { redactCase } from './redact-case.js';

/** Pure builders: draft (T6), comparability / compare / dashboard / alert (T8). Stubs. */

/** Run summary as the domain sees it: the API shape plus the FULL hashes (never exposed). */
export interface RunSummaryRecord extends EvalRunSummary {
  dataset_hash: string;
  config_hash: string;
}
export interface RunDetailRecord extends EvalRunDetail {
  dataset_hash: string;
  config_hash: string;
}

export interface DraftSource {
  finding: {
    id: string;
    title: string;
    file: string;
    start_line: number;
    end_line: number;
    severity: Severity;
    category: FindingCategory;
    accepted_at: string | null;
    dismissed_at: string | null;
  };
  review: { agent_id: string | null; head_sha: string | null };
  /** `pr_files.patch` of the finding's file only. */
  patch: string;
  pr: { title: string | null; body: string | null; files_head_sha: string | null };
  /** Names already used by the agent's cases (slug collision, AC-10). */
  takenNames: Set<string>;
  existingCaseId: string | null;
}

/** A GitHub-style patch has no file headers; add them so the text parses as a unified diff. */
function withFileHeaders(patch: string, file: string): string {
  if (/^(diff --git |--- )/.test(patch)) return patch;
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n${patch}`;
}

export function buildDraft(ctx: DraftSource): EvalCaseDraft {
  const { finding, review, pr } = ctx;
  const { value, redactions } = redactCase({
    input_diff: withFileHeaders(ctx.patch, finding.file),
    input_files: null,
    input_meta: { pr_title: pr.title, pr_body: pr.body } as EvalInputMeta,
    expected_output: [
      {
        expect: finding.dismissed_at ? 'must_not_flag' : 'must_find',
        file: finding.file,
        start_line: finding.start_line,
        end_line: finding.end_line,
        severity: finding.severity,
        category: finding.category,
        title: finding.title,
      },
    ],
  });
  return {
    name: slugifyName(finding.title, ctx.takenNames),
    input_diff: value.input_diff,
    input_files: null,
    input_meta: value.input_meta,
    expected_output: value.expected_output!,
    stale_diff: review.head_sha !== pr.files_head_sha,
    existing_case_id: ctx.existingCaseId,
    redactions,
  };
}

/** Lowercase hyphenated slug; `-2`, `-3` on collision; always within the name limit (AC-10). */
export function slugifyName(title: string, taken: Set<string>): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'case';
  const fit = (suffix: string): string =>
    base.slice(0, MAX_NAME_CHARS - suffix.length).replace(/-+$/, '') + suffix;
  if (!taken.has(fit(''))) return fit('');
  for (let n = 2; ; n++) {
    const candidate = fit(`-${n}`);
    if (!taken.has(candidate)) return candidate;
  }
}

/** Domain error (no platform import); the service maps it to an `AppError`. */
export class DifferentAgentsError extends Error {
  readonly code = 'different_agents';
  readonly statusCode = 422;
  constructor() {
    super('Runs belong to different agents');
  }
}

/** Public summary: the full hashes and heavy fields never leave the domain (AC-17, AC-51). */
function toSummary(r: RunSummaryRecord | RunDetailRecord): EvalRunSummary {
  const { dataset_hash: _d, config_hash: _c, ...rest } = r as RunDetailRecord;
  const { agent_config: _a, results: _r, ...summary } = rest;
  return summary;
}

/**
 * `a` = the newer run, `b` = the one before it (AC-50): both full, succeeded, error-free,
 * same FULL dataset hash.
 */
export function isComparable(
  a: RunSummaryRecord,
  b: RunSummaryRecord | null | undefined,
): { ok: true } | { ok: false; reason?: EvalDeltaReason } {
  if (!b) return { ok: false, reason: 'no_previous' };
  for (const r of [a, b]) {
    if (r.scope !== 'all' || r.status !== 'succeeded') return { ok: false };
  }
  if (a.errored_cases > 0 || b.errored_cases > 0) return { ok: false, reason: 'errors' };
  if (a.dataset_hash !== b.dataset_hash) return { ok: false, reason: 'dataset_changed' };
  return { ok: true };
}

const sub = (x: number | null, y: number | null): number | null => (x === null || y === null ? null : x - y);

const METRICS = ['recall', 'precision', 'grounding_pass_rate'] as const;
const METRIC_LABEL: Record<(typeof METRICS)[number], string> = {
  recall: 'Recall',
  precision: 'Precision',
  grounding_pass_rate: 'Grounding pass rate',
};

/** Throws an `AppError` with code `different_agents` (422) for runs of two agents. */
export function buildCompare(a: RunDetailRecord, b: RunDetailRecord): EvalCompare {
  if (a.agent_id !== b.agent_id) {
    throw new DifferentAgentsError();
  }
  const warnings: EvalCompare['warnings'] = [];
  if (a.dataset_hash !== b.dataset_hash) warnings.push('dataset_mismatch');
  if (a.scope !== b.scope) warnings.push('scope_mismatch');
  if (a.errored_cases > 0) warnings.push('errors_in_a');
  if (b.errored_cases > 0) warnings.push('errors_in_b');

  const statusOf = (r: RunDetailRecord, id: string): EvalCompare['per_case'][number]['a'] =>
    r.results.find((x) => x.case_id === id)?.status ?? 'absent';
  const names = new Map<string, string>();
  for (const x of [...a.results, ...b.results]) if (!names.has(x.case_id)) names.set(x.case_id, x.name);

  return {
    a: toSummary(a),
    b: toSummary(b),
    a_config: a.agent_config,
    b_config: b.agent_config,
    config_changed: a.config_hash !== b.config_hash,
    deltas: {
      recall: sub(b.recall, a.recall),
      precision: sub(b.precision, a.precision),
      grounding_pass_rate: sub(b.grounding_pass_rate, a.grounding_pass_rate),
      invalid_citations: b.invalid_citations - a.invalid_citations,
      cost_usd: sub(b.cost_usd, a.cost_usd),
    },
    per_case: [...names].map(([case_id, name]) => ({ case_id, name, a: statusOf(a, case_id), b: statusOf(b, case_id) })),
    warnings,
  };
}

/** A metric dropped by `ALERT_DROP_THRESHOLD` or more raises the alert; names metrics + versions, no cause (AC-32). */
export function computeAlert(latest: RunSummaryRecord, prev: RunSummaryRecord): EvalAlert | null {
  const dropped = METRICS.filter((m) => {
    const now = latest[m];
    const before = prev[m];
    if (now === null || before === null) return false;
    // round away binary float noise (0.5 - 0.48 = 0.02000000000000002)
    return Math.round((before - now) * 1e9) / 1e9 >= ALERT_DROP_THRESHOLD;
  });
  if (dropped.length === 0) return null;
  const parts = dropped.map((m) => `${METRIC_LABEL[m]} ${Math.round((prev[m]! - latest[m]!) * 100)}pt lower`);
  return {
    metrics: dropped,
    text: `${parts.join(', ')} on v${latest.agent_version} compared with v${prev.agent_version}.`,
  };
}

const byCreated = (x: RunSummaryRecord, y: RunSummaryRecord): number =>
  x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : 0;

const trendPoint = (r: RunSummaryRecord): EvalTrendPoint => ({
  run_id: r.id,
  ran_at: r.created_at,
  agent_version: r.agent_version,
  recall: r.recall,
  precision: r.precision,
  grounding_pass_rate: r.grounding_pass_rate,
});

/** `runs` of ONE agent in any order; picks succeeded `scope='all'` runs itself (AC-50). */
export function buildDashboard(
  runs: RunSummaryRecord[],
  agent: { id: string; name: string; cases_total: number },
): EvalDashboardAgent {
  const full = runs.filter((r) => r.scope === 'all');
  const succeeded = full.filter((r) => r.status === 'succeeded').sort(byCreated);
  const current = succeeded.at(-1) ?? null;
  const previous = succeeded.at(-2) ?? null;

  let delta: EvalDashboardAgent['delta'] = null;
  let alert: EvalAlert | null = null;
  let reason: EvalDeltaReason | null = null;
  if (current) {
    const cmp = isComparable(current, previous);
    if (cmp.ok) {
      delta = {
        recall: sub(current.recall, previous!.recall),
        precision: sub(current.precision, previous!.precision),
        grounding_pass_rate: sub(current.grounding_pass_rate, previous!.grounding_pass_rate),
      };
      alert = computeAlert(current, previous!);
    } else {
      reason = cmp.reason ?? 'no_previous';
    }
  } else {
    reason = 'no_previous';
  }

  return {
    kind: 'agent',
    agent_id: agent.id,
    agent_name: agent.name,
    cases_total: agent.cases_total,
    current: current ? toSummary(current) : null,
    delta,
    delta_reason: reason,
    alert,
    trend: succeeded.map(trendPoint),
    recent_runs: [...full].sort(byCreated).reverse().map(toSummary),
  };
}

export { toSummary as toRunSummary };
