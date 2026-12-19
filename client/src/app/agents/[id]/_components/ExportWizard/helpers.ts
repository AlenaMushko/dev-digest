import type { CiExportInputBody, CiExportPreview, CiPostAs } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { WORKFLOW_PATH } from "./constants";

export interface WizardOptions {
  triggers: string[];
  postAs: CiPostAs;
}

/** Trigger order is fixed (not click order) so the same selection always yields the same request. */
export function toggleTrigger(current: string[], trigger: string, order: readonly string[]): string[] {
  const next = current.includes(trigger) ? current.filter((t) => t !== trigger) : [...current, trigger];
  return order.filter((t) => next.includes(t));
}

/** The request body shared by preview, PR install and ZIP (triggers always explicit, AC-22). */
export function buildInput(args: {
  repo: string;
  base: string;
  options: WizardOptions;
  workflowEdit: string | null;
  fingerprint: string | null;
  confirmReplace?: boolean;
  confirmBranchReuse?: boolean;
  action?: "open_pr" | "files";
}): CiExportInputBody {
  return {
    repo: args.repo,
    target: "gha",
    action: args.action ?? "open_pr",
    post_as: args.options.postAs,
    triggers: args.options.triggers,
    base: args.base,
    workflow_yaml: args.workflowEdit,
    expected_fingerprint: args.fingerprint,
    confirm_replace: args.confirmReplace ?? false,
    confirm_branch_reuse: args.confirmBranchReuse ?? false,
  };
}

/** The generated workflow in a preview response (the only editable file). */
export const workflowOf = (preview: CiExportPreview | undefined): string =>
  preview?.files.find((f) => f.path === WORKFLOW_PATH)?.contents ?? "";

export const errorCodeOf = (e: unknown): string | null => (e instanceof ApiError ? (e.code ?? null) : null);

/** Offers a ZIP blob to the browser as a download (no-op where object URLs are unavailable). */
export function downloadBlob(blob: Blob, filename: string): void {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
