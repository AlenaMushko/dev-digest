import { z } from 'zod';
import { ApiHttpError } from '../api/errors.js';
import type { BlastRadius } from '../api/types.js';
import { continuationHint, fitPage, normalizePaging, type Capped } from '../core/budget.js';
import { fail, ok, ToolError } from '../core/errors.js';
import { resolveRepoRef } from '../core/resolvers.js';
import { BlastOutput, DEFAULTS, DetailArg, PaginationArgs, PrArg, RepoArgs, SymbolArg, type BlastSymbol } from '../core/schemas.js';
import { guarded, tool } from './types.js';

type Downstream = BlastRadius['downstream'][number];

/** concise: at most N callers per symbol (reported as `field_cap`); full: every caller the index returned. */
function project(d: Downstream, detail: 'concise' | 'full'): Capped<BlastSymbol> {
  const cap = detail === 'concise' ? DEFAULTS.blastConciseCallers : Number.POSITIVE_INFINITY;
  const callers = d.callers.slice(0, cap);
  return {
    value: {
      name: d.symbol,
      callers_total: d.callers_total,
      callers,
      endpoints: d.endpoints_affected,
      crons: d.crons_affected,
    },
    capped: callers.length < d.callers.length,
  };
}
const minimal = (d: Downstream): BlastSymbol => ({
  name: d.symbol,
  callers_total: d.callers_total,
  callers: [],
  endpoints: [],
  crons: [],
});

const DEGRADED_NEXT: Record<string, string> = {
  flag_off: 'repo intelligence is turned off on the DevDigest server (REPO_INTEL_ENABLED); enable it and re-index, then call again',
  index_failed: 're-index the repository in DevDigest (Project Context → Re-index), then call again',
  index_partial: 'results may be incomplete; re-index the repository in DevDigest (Project Context → Re-index) for full results',
  repo_too_large: 'the repository is too large to index fully; treat missing callers as unknown',
  no_data: 'the repository has no usable index yet; index it in DevDigest (Project Context → Re-index), then call again',
};

export const getBlastRadius = tool({
  name: 'get_blast_radius',
  title: 'Blast radius',
  description:
    "List symbols in a PR's changed files with their callers, affected HTTP endpoints and cron jobs, from the prebuilt index (read-only, no LLM). The PR must already be in DevDigest.",
  inputSchema: { ...RepoArgs, pr: PrArg, symbol: SymbolArg, ...PaginationArgs, detail: DetailArg },
  outputSchema: BlastOutput,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: (args, ctx) =>
    guarded(async () => {
      const call = ctx.signal ? { signal: ctx.signal } : undefined;
      const repo = await resolveRepoRef(ctx.api, args, call);
      let blast: BlastRadius;
      try {
        blast = await ctx.api.getBlastRadius(repo.id, args.pr, call);
      } catch (e) {
        if (e instanceof ApiHttpError && e.status === 404) {
          return fail(
            new ToolError({
              code: 'pr_not_found',
              message: `PR #${args.pr} is not in the local DevDigest database for ${repo.full_name}.`,
              next: 'open the PR in DevDigest (or call get_findings / run_agent_on_pr, which sync PRs), then call get_blast_radius again',
            }),
          );
        }
        throw e;
      }

      const detail = args.detail ?? DEFAULTS.detail;
      const wanted = args.symbol?.trim() ? args.symbol.trim() : null;
      const rows = wanted ? blast.downstream.filter((d) => d.symbol === wanted) : blast.downstream;
      const { limit, offset } = normalizePaging(args, DEFAULTS.blastLimit, DEFAULTS.maxLimit);
      const envelope = {
        repo: repo.full_name,
        pr: args.pr,
        head_sha: blast.head_sha,
        index_sha: blast.index_sha,
        indexed_at: blast.indexed_at,
        degraded: blast.degraded,
        reason: blast.reason as z.infer<typeof BlastOutput>['reason'],
        stats: blast.stats,
        index_cap_hit: blast.truncated,
        summary: blast.summary,
      };
      const fit = fitPage({
        all: rows,
        offset,
        limit,
        budgetChars: ctx.config.outputBudgetChars[detail],
        reservedChars: JSON.stringify(envelope).length * 2 + (detail === 'full' ? JSON.stringify(blast.changed_symbols).length * 2 : 0) + 400,
        render: (d) => project(d, detail),
        minimal,
      });
      const hint = continuationHint(fit.pagination, fit.truncation);

      const lines = [`${repo.full_name}#${args.pr}: ${blast.summary}`];
      for (const s of fit.items) {
        lines.push(
          `- ${s.name}: ${s.callers_total} caller(s)` +
            (s.endpoints.length ? `; endpoints: ${s.endpoints.join(', ')}` : '') +
            (s.crons.length ? `; crons: ${s.crons.join(', ')}` : ''),
        );
        for (const c of s.callers) lines.push(`    ${c.file}:${c.line} (${c.name})`);
      }
      const notes: string[] = [];
      if (blast.degraded) {
        notes.push(`Index incomplete (${blast.reason ?? 'no_data'}): an empty or short list does NOT mean "no callers". ${DEGRADED_NEXT[blast.reason ?? 'no_data'] ?? ''}`.trim());
      } else if (blast.downstream.length === 0) {
        notes.push(
          blast.changed_symbols.length === 0
            ? 'No indexed symbols were found in the changed files.'
            : 'Complete index: no downstream callers were found for the symbols in the changed files.',
        );
      } else if (wanted && rows.length === 0) {
        notes.push(`No callers recorded for symbol "${wanted}"; call without symbol to list the impacted symbols.`);
      }
      if (blast.index_sha === null) notes.push('Index revision unknown: caller line numbers cannot be pinned to a commit.');
      if (blast.head_sha === null) notes.push("The PR's changed-file list may not match its current revision.");
      if (blast.truncated) notes.push('The index capped callers per symbol; callers_total is the real count.');
      if (fit.truncation.reason === 'field_cap') notes.push('Some callers were omitted per symbol (concise); use detail=full for all returned callers.');
      if (hint) notes.push(hint);
      lines.push(...notes);

      const next = blast.degraded
        ? (DEGRADED_NEXT[blast.reason ?? 'no_data'] ?? undefined)
        : hint ?? undefined;
      return ok(
        {
          status: 'ok',
          ...envelope,
          symbols: fit.items,
          ...(detail === 'full' ? { changed_symbols: blast.changed_symbols } : {}),
          pagination: fit.pagination,
          truncation: fit.truncation,
          ...(next ? { next } : {}),
        },
        lines.join('\n'),
      );
    }),
});
