import { capText, continuationHint, fitPage, normalizePaging, type Capped } from '../core/budget.js';
import { fail, ok, ToolError } from '../core/errors.js';
import { resolveRepoRef } from '../core/resolvers.js';
import {
  ConventionsOutput,
  ConventionStatusArg,
  DEFAULTS,
  DetailArg,
  FIELD_CAPS,
  PaginationArgs,
  RepoArgs,
  type ConventionItem,
} from '../core/schemas.js';
import type { Convention } from '../api/types.js';
import { guarded, tool } from './types.js';

type Status = 'pending' | 'accepted' | 'rejected';
const statusOf = (c: Convention): Status => c.status ?? (c.accepted ? 'accepted' : 'pending');

/** Stable type: always [{path, line_start, line_end}]; `full` adds `snippet`. */
function evidenceOf(c: Convention, withSnippet: boolean) {
  const rows = c.evidence?.length
    ? c.evidence.map((e) => ({ path: e.path, line_start: e.line_start, line_end: e.line_end, snippet: e.snippet }))
    : c.evidence_path
      ? [{ path: c.evidence_path, line_start: null, line_end: null, snippet: c.evidence_snippet ?? '' }]
      : [];
  let capped = false;
  const out = rows.map(({ snippet, ...pos }) => {
    if (!withSnippet) return pos;
    const s = capText(snippet, FIELD_CAPS.snippet);
    capped ||= s.capped;
    return { ...pos, snippet: s.value };
  });
  return { out, capped };
}

function project(c: Convention, detail: 'concise' | 'full'): Capped<ConventionItem> {
  const rule = capText(c.rule, FIELD_CAPS.text);
  const ev = evidenceOf(c, detail === 'full');
  const base = {
    id: c.id,
    rule: rule.value,
    status: statusOf(c),
    category: c.category ?? null,
    confidence: c.confidence,
    evidence: ev.out,
  };
  if (detail === 'concise') return { value: base, capped: rule.capped };
  const bad = c.bad_example ? capText(c.bad_example, FIELD_CAPS.text) : null;
  return {
    value: { ...base, bad_example: bad?.value ?? null },
    capped: rule.capped || ev.capped || (bad?.capped ?? false),
  };
}

const minimal = (c: Convention): ConventionItem => ({ id: c.id, rule: capText(c.rule, FIELD_CAPS.minimalTitle).value });

const byConfidence = (a: Convention, b: Convention) => b.confidence - a.confidence || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const getConventions = tool({
  name: 'get_conventions',
  title: 'Repo conventions',
  description: 'Get the coding conventions DevDigest extracted for a repository (accepted by default), with evidence. Never starts a scan.',
  inputSchema: { ...RepoArgs, status: ConventionStatusArg, ...PaginationArgs, detail: DetailArg },
  outputSchema: ConventionsOutput,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: (args, ctx) =>
    guarded(async () => {
      const call = ctx.signal ? { signal: ctx.signal } : undefined;
      const repo = await resolveRepoRef(ctx.api, args, call);
      const page = await ctx.api.listConventions(repo.id, call);
      if (page.scan === null && page.candidates.length === 0) {
        return fail(
          new ToolError({
            code: 'not_scanned',
            message: `${repo.full_name} has never been scanned for conventions.`,
            next: 'scan the repository in the DevDigest UI (Conventions → Scan); this tool never scans because a scan spends LLM tokens',
          }),
        );
      }
      const filter = args.status ?? DEFAULTS.conventionsStatus;
      const detail = args.detail ?? DEFAULTS.detail;
      const { limit, offset } = normalizePaging(args, DEFAULTS.conventionsLimit, DEFAULTS.maxLimit);
      const rows = page.candidates.filter((c) => (filter === 'all' ? true : statusOf(c) === filter)).sort(byConfidence);
      const envelope = { repo: repo.full_name, scan: page.scan, filter };
      const fit = fitPage({
        all: rows,
        offset,
        limit,
        budgetChars: ctx.config.outputBudgetChars[detail],
        reservedChars: JSON.stringify(envelope).length * 2 + 400,
        render: (c) => project(c, detail),
        minimal,
      });
      const hint = continuationHint(fit.pagination, fit.truncation);
      const p = fit.pagination;
      const lines = [
        `${repo.full_name}: ${p.total} ${filter} convention(s); showing ${p.total === 0 ? 0 : p.offset + 1}-${p.offset + p.returned}.`,
        ...fit.items.map((c) => {
          const ev = 'evidence' in c ? c.evidence.map((e) => (e.line_start === null ? e.path : `${e.path}:${e.line_start}-${e.line_end}`)).join(', ') : '';
          return `- ${c.id}: ${c.rule}${ev ? ` [${ev}]` : ''}`;
        }),
      ];
      if (fit.truncation.reason === 'field_cap') lines.push('Some text was shortened to its per-field cap.');
      if (p.total === 0 && filter !== 'all') lines.push(`Next: try status=all, or review pending ones with status=pending.`);
      if (hint) lines.push(hint);
      return ok(
        {
          status: 'ok',
          ...envelope,
          conventions: fit.items,
          pagination: fit.pagination,
          truncation: fit.truncation,
          ...(hint ? { next: hint } : {}),
        },
        lines.join('\n'),
      );
    }),
});
