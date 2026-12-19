import type { CiRun } from "@devdigest/shared";

/** `unknown` is the verdict of any run that produced no usable verdict — never "pass" (AC-79). */
export function verdictKey(run: Pick<CiRun, "verdict">): "pass" | "fail" | "unknown" {
  return run.verdict ?? "unknown";
}

/** GitHub PR URL for a CI run; null when the PR number or repository is unknown. */
export function prUrl(run: Pick<CiRun, "repo_full_name" | "pr_number">): string | null {
  return run.repo_full_name && run.pr_number != null
    ? `https://github.com/${run.repo_full_name}/pull/${run.pr_number}`
    : null;
}

/** Only http(s) links are rendered as links (run data is untrusted text). */
export function safeHref(url: string | null | undefined): string | null {
  return url && /^https:\/\//i.test(url) ? url : null;
}

/** Duration cell text: whole seconds below a minute, `m s` above; "—" when unknown. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}
