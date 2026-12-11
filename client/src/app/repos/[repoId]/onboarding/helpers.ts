import type { OnboardingCoverage, OnboardingSectionKind, OnboardingTour } from "@devdigest/shared";
import { formatRelative } from "@/lib/format";
import { githubBlobUrl as buildBlobUrl } from "@/lib/github-urls";

/** The five tour sections, in display order. */
export const SECTION_KINDS = [
  "architecture",
  "critical_paths",
  "run_locally",
  "reading_path",
  "first_tasks",
] as const satisfies readonly OnboardingSectionKind[];

/** DOM id of a section card; the nav scrolls to it. */
export function sectionAnchorId(kind: OnboardingSectionKind): string {
  return `onboarding-section-${kind}`;
}

/**
 * GitHub file URL pinned to the index snapshot, or null when there is no index_sha
 * (the caller then offers "Copy path"). Pure: never calls the API.
 */
export function githubBlobUrl(owner: string, name: string, indexSha: string | null, path: string): string | null {
  if (!indexSha) return null;
  return buildBlobUrl(`${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, indexSha, path);
}

/** True when the index behind the tour is bounded (partial, too large, or flagged incomplete). */
function isBounded(c: OnboardingCoverage): boolean {
  return c.index_status === "partial" || c.index_reason === "repo_too_large" || c.index_complete === false;
}

type SubtitleT = (key: "subtitle" | "bounded", values?: { files: number; when: string }) => string;

/** "Generated from index of {N} files · last refreshed {relative}" (+ " · bounded"). Never a candidate count. */
export function subtitleFor(
  coverage: OnboardingCoverage,
  generatedAt: string,
  t: SubtitleT,
  opts: { now?: Date; locale?: string } = {},
): string {
  const when = formatRelative(generatedAt, opts.now ?? new Date(), opts.locale ?? "en");
  const base = t("subtitle", { files: coverage.files_indexed, when });
  return isBounded(coverage) ? `${base} · ${t("bounded")}` : base;
}

export type CoverageReasonKey =
  | "indexCapped"
  | "indexUnknown"
  | "pageRankOnly"
  | "newerCheckout"
  | "ecosystem"
  | "llmFailed"
  | "snapshotChanged";

/** Conditions under which the coverage line is shown (AC-66); empty list = show nothing. */
export function coverageReasons(tour: OnboardingTour, coverage: OnboardingCoverage): CoverageReasonKey[] {
  const reasons: CoverageReasonKey[] = [];
  if (coverage.index_complete === false) reasons.push("indexCapped");
  if (coverage.index_complete === null) reasons.push("indexUnknown");
  if (!coverage.hotness_available) reasons.push("pageRankOnly");
  if (!coverage.head_matches_index) reasons.push("newerCheckout");
  if (coverage.llm === "failed") reasons.push("llmFailed");
  if (coverage.snapshot === "changed") reasons.push("snapshotChanged");
  // A section that is not "ok" has no dedicated string; it reuses the generic partial-coverage one.
  if (tour.sections.some((s) => s.status !== "ok") && !reasons.includes("ecosystem")) reasons.push("ecosystem");
  return reasons;
}

/** Writes to the clipboard; resolves false (never throws) when it is missing or rejects. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
