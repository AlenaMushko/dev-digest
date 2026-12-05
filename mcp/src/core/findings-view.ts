/**
 * Pure view over a review: pick the right review (exact run_id, never a fallback), filter,
 * sort deterministically, paginate within the output budget, project concise/full.
 * No I/O — tools feed it data from the API port.
 */
import type { ApiFinding, Pull, Review } from '../api/types.js';
import { capText, continuationHint, fitPage, normalizePaging, type Capped } from './budget.js';
import { ToolError } from './errors.js';
import {
  DEFAULTS,
  FIELD_CAPS,
  SEVERITY_RANK,
  type FindingItem,
  type Pagination,
  type Severity,
  type Truncation,
} from './schemas.js';

export interface SelectOptions {
  runId?: string | undefined;
  /** Restrict "latest" to this agent; with runId it asserts the run belongs to it. */
  agentId?: string | undefined;
}

const time = (r: Review) => Date.parse(r.created_at) || 0;

/** Newest first: created_at DESC, id DESC. */
function newestFirst(a: Review, b: Review): number {
  return time(b) - time(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/**
 * Only kind='review' counts (summaries never). With `runId`: the review of exactly that run,
 * `null` when it is not there (NO fallback to the latest). Without: the latest, optionally per agent.
 */
export function selectReview(reviews: readonly Review[], opts: SelectOptions = {}): Review | null {
  const candidates = reviews.filter((r) => r.kind === 'review');
  if (opts.runId !== undefined) {
    const hit = candidates.find((r) => r.run_id === opts.runId) ?? null;
    if (hit && opts.agentId !== undefined && hit.agent_id !== opts.agentId) {
      throw new ToolError({
        code: 'run_agent_mismatch',
        message: `Run ${opts.runId} belongs to another agent${hit.agent_name ? ` (${hit.agent_name})` : ''}.`,
        next: 'drop the agent argument, or pass the agent that owns this run',
      });
    }
    return hit;
  }
  const pool = opts.agentId === undefined ? candidates : candidates.filter((r) => r.agent_id === opts.agentId);
  return [...pool].sort(newestFirst)[0] ?? null;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Severity rank, file, start_line, end_line, id — a total order, so paging is stable. */
export function compareFindings(a: ApiFinding, b: ApiFinding): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    cmp(a.file, b.file) ||
    a.start_line - b.start_line ||
    a.end_line - b.end_line ||
    cmp(a.id, b.id)
  );
}

const stateOf = (f: ApiFinding): 'open' | 'accepted' | 'dismissed' =>
  f.dismissed_at ? 'dismissed' : f.accepted_at ? 'accepted' : 'open';

function project(f: ApiFinding, detail: 'concise' | 'full'): Capped<FindingItem> {
  const title = capText(f.title, FIELD_CAPS.title);
  const base = {
    id: f.id,
    severity: f.severity,
    file: f.file,
    start_line: f.start_line,
    end_line: f.end_line,
    title: title.value,
    category: f.category,
    state: stateOf(f),
  };
  if (detail === 'concise') return { value: base, capped: title.capped };
  const rationale = capText(f.rationale, FIELD_CAPS.text);
  const suggestion = f.suggestion == null ? null : capText(f.suggestion, FIELD_CAPS.text);
  return {
    value: {
      ...base,
      rationale: rationale.value,
      suggestion: suggestion?.value ?? null,
      confidence: f.confidence,
      kind: f.kind ?? null,
    },
    capped: title.capped || rationale.capped || (suggestion?.capped ?? false),
  };
}

const minimal = (f: ApiFinding): FindingItem => ({
  id: f.id,
  severity: f.severity,
  file: f.file,
  start_line: f.start_line,
  end_line: f.end_line,
  title: capText(f.title, FIELD_CAPS.minimalTitle).value,
});

export interface ViewArgs {
  detail?: 'concise' | 'full' | undefined;
  min_severity?: Severity | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface FindingsView {
  run_id: string | null;
  agent: { id: string | null; name: string | null };
  verdict: string;
  score: number;
  created_at: string;
  /** The PR head moved since this review ran. */
  outdated: boolean;
  summary?: string;
  findings: FindingItem[];
  pagination: Pagination;
  truncation: Truncation;
  next?: string;
}

export function viewFindings(
  review: Review,
  pull: Pick<Pull, 'head_sha'>,
  args: ViewArgs,
  budget: { concise: number; full: number },
): FindingsView {
  const detail = args.detail ?? DEFAULTS.detail;
  const minSeverity = args.min_severity ?? DEFAULTS.minSeverity;
  const { limit, offset } = normalizePaging(args, DEFAULTS.findingsLimit, DEFAULTS.maxLimit);
  const budgetChars = budget[detail];

  const sorted = review.findings
    .filter((f) => SEVERITY_RANK[f.severity] <= SEVERITY_RANK[minSeverity])
    .sort(compareFindings);

  const summary = detail === 'full' ? capText(review.summary, FIELD_CAPS.summary) : null;
  const envelope = {
    run_id: review.run_id,
    agent: { id: review.agent_id, name: review.agent_name },
    verdict: review.verdict,
    score: review.score,
    created_at: review.created_at,
    outdated: Boolean(review.head_sha && pull.head_sha && review.head_sha !== pull.head_sha),
    ...(summary ? { summary: summary.value } : {}),
  };

  const page = fitPage({
    all: sorted,
    offset,
    limit,
    budgetChars,
    // copies=2: the text mirrors structuredContent; +400 for the pagination/truncation/next fields
    reservedChars: JSON.stringify(envelope).length * 2 + 400,
    render: (f) => project(f, detail),
    minimal,
  });

  const truncation: Truncation =
    summary?.capped && !page.truncation.truncated
      ? { ...page.truncation, truncated: true, reason: 'field_cap' }
      : page.truncation;
  const next = continuationHint(page.pagination, truncation);
  return { ...envelope, findings: page.items, pagination: page.pagination, truncation, ...(next ? { next } : {}) };
}

/** Compact text twin of the view (what the model reads). */
export function renderFindingsText(view: FindingsView, minSeverity: Severity = DEFAULTS.minSeverity): string {
  const p = view.pagination;
  const lines = [
    `Review by ${view.agent.name ?? 'unknown agent'} (run ${view.run_id ?? 'n/a'}, ${view.created_at}): ` +
      `verdict ${view.verdict}, score ${view.score}.` +
      (view.outdated ? ' OUTDATED: the PR head changed after this review.' : ''),
  ];
  if (view.summary) lines.push(`Summary: ${view.summary}`);
  const from = p.total === 0 ? 0 : p.offset + 1;
  lines.push(`Findings ${from}-${p.offset + p.returned} of ${p.total} (severity >= ${minSeverity}):`);
  for (const f of view.findings) {
    lines.push(`- [${f.severity}] ${f.file}:${f.start_line}-${f.end_line} ${f.title} (${f.id})`);
    if ('rationale' in f) {
      lines.push(`    why: ${f.rationale}`);
      if (f.suggestion) lines.push(`    fix: ${f.suggestion}`);
    }
  }
  if (view.truncation.reason === 'field_cap') {
    lines.push('Some text was shortened to its per-field cap (title 200, rationale/suggestion 600 chars); the full text is not available through this tool.');
  }
  if (view.next) lines.push(view.next);
  return lines.join('\n');
}
