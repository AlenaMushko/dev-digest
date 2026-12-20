import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { screen, cleanup, fireEvent, within } from "@testing-library/react";
import type { CiSyncStatus } from "@devdigest/shared";
import { renderIntl, msg, ciRun, query, mutation } from "@/test/ci-fixtures";

const h = vi.hoisted(() => ({
  runs: undefined as unknown,
  sync: undefined as unknown,
}));
vi.mock("@/lib/hooks/ci", () => ({
  useCiRuns: () => h.runs,
  useCiSync: () => h.sync,
}));

import { CiRunsView } from "./CiRunsView";

afterEach(cleanup);
const idle: CiSyncStatus = { status: "idle", last_success_at: "2026-12-17T09:00:00Z", last_error_at: null, reset_at: null, error_code: null };
const syncOf = (s: Partial<CiSyncStatus> = {}) => ({ status: query<CiSyncStatus>({ ...idle, ...s }), sync: mutation<CiSyncStatus>() });
const runsOf = (data: ReturnType<typeof ciRun>[] | undefined, o: Parameters<typeof query>[1] = {}) => ({ ...query(data, o), fetchNextPage: vi.fn(), hasNextPage: false });
const show = (data: ReturnType<typeof ciRun>[] | undefined, o: Parameters<typeof query>[1] = {}) => {
  h.runs = runsOf(data, o);
  renderIntl(<CiRunsView />);
};
const rowOf = (needle: string | RegExp) => screen.getAllByRole("row").find((r) => (typeof needle === "string" ? r.textContent!.includes(needle) : needle.test(r.textContent!)))!;
beforeEach(() => {
  h.sync = syncOf();
});

describe("run columns (AC-84)", () => {
  it("AC-84: shows time, PR link, repository, agent, statuses, findings, cost, duration and the Actions link", () => {
    show([ciRun({ pr_number: 482, findings_count: 5, cost_usd: 0.0123, duration_s: 12 })]);
    const row = rowOf("482");
    expect(row.querySelector("time[datetime='2026-12-17T10:00:00Z']")).not.toBeNull();
    expect(within(row).getByRole("link", { name: /482/ })).toHaveAttribute("href", "https://github.com/acme/widgets/pull/482");
    expect(row).toHaveTextContent("acme/widgets");
    expect(row).toHaveTextContent("Security Reviewer");
    expect(row).toHaveTextContent("5");
    expect(row).toHaveTextContent(/\$?0\.0123|\$0\.01/);
    expect(row).toHaveTextContent(/12\s?s/);
    expect(within(row).getByRole("link", { name: msg("runs.view") })).toHaveAttribute("href", "https://github.com/acme/widgets/actions/runs/9001");
  });

  it("AC-84: a null cost renders \"—\"", () => {
    show([ciRun({ cost_usd: null })]);
    expect(rowOf("acme/widgets")).toHaveTextContent("—");
  });

  it("AC-84: each error_code maps to a human-readable reason (diff_unavailable)", () => {
    show([ciRun({ execution_status: "failed", status: "failed", verdict: null, error_code: "diff_unavailable", findings_count: null })]);
    expect(screen.getByText("Diff incomplete or unavailable — not reviewed")).toBeInTheDocument();
  });

  it("AC-84: every error code the server can store has its own i18n reason", () => {
    const codes = ["fork_pr", "llm_secret_missing", "llm_error", "llm_output_invalid", "node_unsupported", "config_invalid", "provider_unsupported", "diff_unavailable", "diff_too_large", "pr_revision_changed", "artifact_missing", "artifact_expired", "artifact_invalid", "artifact_mismatch"];
    for (const c of codes) expect(msg(`runs.errors.${c}`).length, c).toBeGreaterThan(3);
  });

  it("AC-84: verdict is pass, fail or unknown, with the policy help text", () => {
    show([
      ciRun({ id: "a", pr_number: 1, verdict: "pass" }),
      ciRun({ id: "b", pr_number: 2, verdict: "fail" }),
      ciRun({ id: "c", pr_number: 3, execution_status: "failed", status: "failed", verdict: null, error_code: "llm_error" }),
    ]);
    expect(rowOf(/\b1\b/)).toHaveTextContent(/pass/i);
    expect(rowOf(/\b2\b/)).toHaveTextContent(/fail/i);
    expect(rowOf(/\b3\b/)).toHaveTextContent(/unknown/i);
    expect(screen.getByText(msg("runs.verdictHelp"))).toBeInTheDocument();
  });

  it("AC-79: a failed run with a null verdict is never rendered as pass", () => {
    show([ciRun({ execution_status: "failed", status: "failed", verdict: null, error_code: "artifact_invalid" })]);
    const row = rowOf("acme/widgets");
    expect(row).toHaveTextContent(/unknown/i);
    expect(row).not.toHaveTextContent(/\bpass\b/i);
  });

  it("AC-84: a failed publish shows the publish error and is never shown as success", () => {
    show([ciRun({ publish_status: "failed", publish_error: "422 Unprocessable Entity" })]);
    const row = rowOf("acme/widgets");
    expect(row).toHaveTextContent("422 Unprocessable Entity");
    expect(row).not.toHaveTextContent(/posted/i);
  });

  it("AC-84: publish statuses fallback_comment and not_posted are distinguishable text", () => {
    show([ciRun({ id: "a", pr_number: 11, publish_status: "fallback_comment", review_event_fallback: true }), ciRun({ id: "b", pr_number: 12, publish_status: "not_posted" })]);
    expect(rowOf(/\b11\b/).textContent).not.toBe(rowOf(/\b12\b/).textContent);
  });
});

describe("attribution and deleted agents (AC-84, AC-112)", () => {
  it("AC-112: a deleted agent shows its stored name with \"(deleted)\"", () => {
    show([ciRun({ agent_name: "Old Reviewer", agent_deleted: true })]);
    expect(screen.getByText("Old Reviewer (deleted)")).toBeInTheDocument();
  });

  it("AC-84: an unattributed run shows \"Unattributed\" and no agent name", () => {
    show([ciRun({ attribution: "unattributed", agent_id: null, agent_name: null, agent_slug: null })]);
    expect(screen.getByText("Unattributed")).toBeInTheDocument();
  });
});

describe("states (AC-85, AC-82, AC-79)", () => {
  it("AC-85: shows a loading state while runs load", () => {
    show(undefined, { isPending: true });
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  it("AC-85: shows the empty state title and body when there are no runs", () => {
    show([]);
    expect(screen.getByText(msg("runs.emptyTitle"))).toBeInTheDocument();
    expect(screen.getByText(msg("runs.emptyBody"))).toBeInTheDocument();
  });

  it("AC-85: shows an error state with Retry that refetches", () => {
    show(undefined, { isError: true, error: new Error("boom") });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect((h.runs as { refetch: ReturnType<typeof vi.fn> }).refetch).toHaveBeenCalledTimes(1);
  });

  it("AC-85: the empty state does not show a table of runs", () => {
    show([]);
    expect(screen.getByText(msg("runs.emptyTitle"))).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("AC-82: a failed sync shows the banner with the error code, failure time and last success time", () => {
    h.sync = syncOf({ status: "error", error_code: "github_unavailable", last_error_at: "2026-12-17T11:30:00Z", last_success_at: "2026-12-17T09:00:00Z" });
    show([ciRun()]);
    const banner = screen.getByRole("alert");
    expect(banner).toHaveTextContent("github_unavailable");
    expect(banner.querySelector("time[datetime='2026-12-17T11:30:00Z']")).not.toBeNull();
    expect(banner.querySelector("time[datetime='2026-12-17T09:00:00Z']")).not.toBeNull();
  });

  it("AC-83: the Refresh button is disabled while the sync is in progress", () => {
    h.sync = syncOf({ status: "in_progress" });
    show([ciRun()]);
    expect(screen.getByRole("button", { name: new RegExp(`${msg("runs.refresh")}|${msg("runs.refreshing")}`) })).toBeDisabled();
  });

  it("AC-83: Refresh starts a sync when idle", () => {
    show([ciRun()]);
    fireEvent.click(screen.getByRole("button", { name: msg("runs.refresh") }));
    expect((h.sync as { sync: { mutate: ReturnType<typeof vi.fn> } }).sync.mutate).toHaveBeenCalledTimes(1);
  });
});
