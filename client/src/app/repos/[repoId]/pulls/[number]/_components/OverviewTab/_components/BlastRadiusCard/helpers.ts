import type { BlastRadius, DownstreamImpact } from "@devdigest/shared";
import { githubBlobUrl } from "@/lib/github-urls";
import { DEGRADED_REASONS, SHORT_SHA_LENGTH, type DegradedReason } from "./constants";

export type BlastViewState = "no_changed" | "no_callers" | "degraded" | "ok";

/**
 * What the card must say. An incomplete index (`degraded`) is NEVER reported as
 * "no callers": absence of callers is only meaningful for a complete index.
 */
export function resolveBlastState(b: BlastRadius): BlastViewState {
  if (b.degraded) return "degraded";
  if (b.downstream.length > 0) return "ok";
  return b.changed_symbols.length === 0 ? "no_changed" : "no_callers";
}

/** Known reason, or `no_data` for an unexpected one (never render a missing key). */
export function toDegradedReason(reason: string | null): DegradedReason {
  return (DEGRADED_REASONS as readonly string[]).includes(reason ?? "") ? (reason as DegradedReason) : "no_data";
}

/**
 * Callers were read from the INDEX snapshot, so their lines are only correct at
 * `index_sha` (not the PR head). No sha or repo → no link.
 */
export function callerHref(
  repoFullName: string | null | undefined,
  indexSha: string | null,
  file: string,
  line: number,
): string | null {
  if (!repoFullName || !indexSha) return null;
  return githubBlobUrl(repoFullName, indexSha, file, line);
}

export function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, SHORT_SHA_LENGTH) : "";
}

export function formatIndexedAt(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
}

/** True when the server's per-symbol cap hid some callers. */
export function isCapped(d: DownstreamImpact): boolean {
  return d.callers.length < d.callers_total;
}
