/* Brief deep link into the Files tab (stub, Wave 0): throws only when called. */
"use client";

export interface UseBriefDeepLinkInput {
  files: ReadonlyArray<{ path: string }>;
  headSha: string | null;
  /** The loaded `smartDiff.head_sha ?? null`. */
  diffSha: string | null;
  /** Smart diff settled (data or error). */
  diffLoaded: boolean;
  ui: unknown;
  order: unknown;
}

export interface BriefDeepLinkResult {
  notice: "lineStale" | "lineNotShown" | "fileNotInDiff" | null;
  noticeLine: number | null;
  currentLine: { path: string; line: number } | null;
  fromBrief: boolean;
}

export function useBriefDeepLink(_input: UseBriefDeepLinkInput): BriefDeepLinkResult {
  throw new Error("NOT_IMPLEMENTED");
}
