/* Shared fixtures for the Export-to-CI client tests (test-only): real i18n messages,
   data builders and a provider wrapper. Hooks are mocked per test file (AGENTS.md:
   "fetch mocked"; component tests mock the data-hook module). */
import React from "react";
import { vi, expect } from "vitest";
import { render, configure, getConfig } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { AgentCiOverview, CiInstallation, CiPreflight, CiRun, CiExportPreview } from "@devdigest/shared";
import ciMessages from "../../messages/en/ci.json";
import agentsMessages from "../../messages/en/agents.json";
import commonMessages from "../../messages/en/common.json";
import { ToastProvider } from "@/lib/toast";

export { ciMessages };

// A missing element is a failed assertion about the UI, not a harness error.
const baseElementError = getConfig().getElementError;
configure({
  getElementError: (message, container) => {
    const e = baseElementError(message, container);
    e.name = "AssertionError";
    return e;
  },
});

/** Resolve a key of `ci.json`; a missing key fails the test with the key name (RED for the right reason). */
export function msg(path: string, vars: Record<string, string | number> = {}): string {
  const v = path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], ciMessages);
  if (typeof v !== "string") expect.fail(`missing i18n key ci.${path} in messages/en/ci.json`);
  return Object.entries(vars).reduce((s, [k, val]) => s.replaceAll(`{${k}}`, String(val)), v as string);
}

export function renderIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ ci: ciMessages, agents: agentsMessages, common: commonMessages }} onError={() => {}} getMessageFallback={({ namespace, key }) => `${namespace}.${key}`}>
      <ToastProvider>{ui}</ToastProvider>
    </NextIntlClientProvider>,
  );
}

export const installation = (o: Partial<CiInstallation> = {}): CiInstallation => ({
  id: "i1", agent_id: "ag1", repo: "acme/widgets", target_type: "gha", installed_at: "2026-12-10T10:00:00Z",
  status: "active", base_branch: "main", branch: "devdigest/ci", pr_number: 12, pr_url: "https://github.com/acme/widgets/pull/12",
  last_commit_sha: "a".repeat(40), post_as: "github_review", triggers: ["opened", "synchronize"], agent_slug: "security-reviewer",
  agent_version: 3, workflow_format_version: 1, exported_fingerprint: "f", applied_fingerprint: "f", activated_at: "2026-12-11T10:00:00Z",
  superseded_at: null, last_sync_at: null, last_sync_error_code: null, last_sync_error_at: null, error_code: null,
  last_run_status: null, last_run_at: null, ...o,
});

export const ciRun = (o: Partial<CiRun> = {}): CiRun => ({
  id: "r1", ci_installation_id: "i1", pr_number: 7, ran_at: "2026-12-17T10:00:00Z", status: "completed", findings_count: 2,
  cost_usd: 0.0123, github_url: "https://github.com/acme/widgets/actions/runs/9001", source: "ci", agent: "Security Reviewer", duration_s: 12,
  agent_run_id: "ar1", repo_full_name: "acme/widgets", workflow_run_id: 9001, run_attempt: 1, head_sha: "a".repeat(40), base_sha: "b".repeat(40),
  execution_status: "completed", verdict: "pass", review_event: "approve", review_event_fallback: false, publish_status: "posted",
  publish_error: null, error_code: null, attribution: "confirmed", agent_id: "ag1", agent_name: "Security Reviewer",
  agent_slug: "security-reviewer", agent_deleted: false, ...o,
});

export const overview = (installations: CiInstallation[] = [], runs: CiRun[] = []): AgentCiOverview => ({ installations, runs });

export const preflight = (o: Partial<CiPreflight> = {}): CiPreflight => ({
  repo: "acme/widgets", default_branch: "main", error_code: null,
  checks: { pat_present: "ok", repo_readable: "ok", branch_write: "ok", workflow_write: "ok", pr_create: "ok", actions_read: "ok" },
  can_open_pr: true, blocked_reason: null, secrets: [{ name: "OPENAI_API_KEY", state: "configured" }],
  existing_installation: null, branch: null, ...o,
});

export const WORKFLOW_PATH = ".github/workflows/devdigest-review.yml";
export const preview = (n = 3, workflow = "# devdigest-workflow-format: 1\non:\n  pull_request: {}\n"): CiExportPreview => ({
  files: [
    ...Array.from({ length: n - 1 }, (_, i) => ({ path: `.devdigest/file-${i}.txt`, contents: `c${i}`, editable: false })),
    { path: WORKFLOW_PATH, contents: workflow, editable: true },
  ],
  fingerprint: "p".repeat(64), workflow_format_version: 1, obsolete_paths: [],
});

/** A controllable `useMutation`-shaped double. */
export const mutation = <T,>(result?: T) => {
  const mutate = vi.fn();
  const mutateAsync = vi.fn(async (..._a: unknown[]) => result as T);
  return { mutate, mutateAsync, data: undefined as T | undefined, error: null, isPending: false, isError: false, isSuccess: false, reset: vi.fn() };
};
export const query = <T,>(data: T | undefined, o: Partial<{ isPending: boolean; isError: boolean; error: Error | null }> = {}) => ({
  data, error: o.error ?? null, isPending: o.isPending ?? false, isLoading: o.isPending ?? false, isError: o.isError ?? false, refetch: vi.fn(async () => ({})),
});
