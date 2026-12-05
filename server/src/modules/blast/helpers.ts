import type { BlastRadius, DownstreamImpact } from '@devdigest/shared';
import type { BlastResult } from '../repo-intel/index.js';

/**
 * Pure mapping BlastResult (facade) → BlastRadius (contract). The ONLY place
 * UI and MCP numbers come from; clients never recount.
 *
 * - `downstream`: one entry per symbol NAME with ≥1 resolved caller, ordered by
 *   `callers_total` desc then name (deterministic). Callers keep facade order.
 * - `callers_total`: distinct callers BEFORE the repo-intel per-symbol cap.
 * - `stats.callers`: Σ `callers_total` (caller→symbol pairs; a caller reaching
 *   two symbols counts twice — exact, since pre-cap callers are not returned).
 * - endpoints/crons per symbol: union of `file_facts` of that symbol's callers.
 */
export function toBlastRadius(blast: BlastResult, headSha: string | null): BlastRadius {
  const bySymbol = new Map<string, BlastResult['callers']>();
  for (const c of blast.callers) {
    const list = bySymbol.get(c.viaSymbol);
    if (list) list.push(c);
    else bySymbol.set(c.viaSymbol, [c]);
  }

  const downstream: DownstreamImpact[] = [...bySymbol.entries()].map(([symbol, callers]) => {
    const endpoints = new Set<string>();
    const crons = new Set<string>();
    for (const c of callers) {
      const facts = blast.factsByFile?.[c.file];
      for (const e of facts?.endpoints ?? []) endpoints.add(e);
      for (const k of facts?.crons ?? []) crons.add(k);
    }
    return {
      symbol,
      callers: callers.map((c) => ({ name: c.symbol, file: c.file, line: c.line })),
      callers_total: Math.max(blast.callersTotal[symbol] ?? callers.length, callers.length),
      endpoints_affected: [...endpoints],
      crons_affected: [...crons],
    };
  });
  downstream.sort((a, b) => b.callers_total - a.callers_total || a.symbol.localeCompare(b.symbol));

  const allEndpoints = new Set(downstream.flatMap((d) => d.endpoints_affected));
  const allCrons = new Set(downstream.flatMap((d) => d.crons_affected));
  const stats = {
    symbols: downstream.length,
    callers: downstream.reduce((n, d) => n + d.callers_total, 0),
    endpoints: allEndpoints.size,
    crons: allCrons.size,
  };
  const degraded = blast.degraded ?? false;
  const reason = degraded ? (blast.reason ?? 'no_data') : null;

  return {
    changed_symbols: blast.changedSymbols.map((s) => ({ name: s.name, file: s.file, kind: s.kind })),
    downstream,
    summary: summarize(stats, blast.changedSymbols.length, reason),
    head_sha: headSha,
    index_sha: blast.indexSha,
    indexed_at: blast.indexedAt ? blast.indexedAt.toISOString() : null,
    degraded,
    reason,
    stats,
    truncated: blast.truncated,
  };
}

function summarize(
  s: { symbols: number; callers: number; endpoints: number; crons: number },
  changedFileSymbols: number,
  reason: string | null,
): string {
  const base =
    `${s.symbols} impacted symbol(s) of ${changedFileSymbols} in changed files: ` +
    `${s.callers} caller(s), ${s.endpoints} endpoint(s), ${s.crons} cron job(s).`;
  return reason ? `${base} Index incomplete (${reason}).` : base;
}
