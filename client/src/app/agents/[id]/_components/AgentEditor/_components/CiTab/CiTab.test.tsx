import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { screen, cleanup, fireEvent, within, waitFor } from "@testing-library/react";
import type { CiSyncStatus, CiUpdateResult } from "@devdigest/shared";
import { renderIntl, msg, installation, ciRun, overview, query, mutation } from "@/test/ci-fixtures";

const h = vi.hoisted(() => ({
  overview: undefined as unknown,
  sync: undefined as unknown,
  update: undefined as unknown as { mutateAsync: ReturnType<typeof vi.fn>; mutate: ReturnType<typeof vi.fn> },
  agentUpdate: { mutate: vi.fn(), isPending: false },
  agent: { id: "ag1", name: "Security Reviewer", ci_fail_on: "critical" } as Record<string, unknown>,
}));
vi.mock("@/lib/hooks/ci", () => ({
  useAgentCi: () => h.overview,
  useCiSync: () => h.sync,
  useCiUpdate: () => h.update,
}));
vi.mock("@/lib/hooks/agents", () => ({
  useAgent: () => ({ data: h.agent, isPending: false }),
  useUpdateAgent: () => h.agentUpdate,
}));
vi.mock("../../../ExportWizard", () => ({
  ExportWizard: ({ open, agentId }: { open: boolean; agentId: string }) => (open ? <div role="dialog">wizard for {agentId}</div> : null),
}));

import { CiTab } from "./CiTab";

afterEach(cleanup);
const idle: CiSyncStatus = { status: "idle", last_success_at: "2026-12-17T09:00:00Z", last_error_at: null, reset_at: null, error_code: null };
const syncOf = (s: Partial<CiSyncStatus> = {}) => ({ status: query<CiSyncStatus>({ ...idle, ...s }), sync: mutation<CiSyncStatus>() });
const show = (installs = [installation()], runs = [ciRun()]) => {
  h.overview = query(overview(installs, runs));
  renderIntl(<CiTab agentId="ag1" />);
};
beforeEach(() => {
  h.sync = syncOf();
  h.update = mutation<CiUpdateResult>({ results: [], updated: 0, total: 0 });
  h.agentUpdate = { mutate: vi.fn(), isPending: false };
  h.agent = { id: "ag1", name: "Security Reviewer", ci_fail_on: "critical" };
});

describe("installation rows (AC-87, AC-88, AC-37, AC-42)", () => {
  it("AC-87: one row per non-replaced installation; replaced ones are not listed", () => {
    show([installation({ id: "i1", repo: "acme/widgets" }), installation({ id: "i2", repo: "acme/gadgets" }), installation({ id: "i3", repo: "acme/old", status: "replaced" })]);
    expect(screen.getByText("acme/widgets")).toBeInTheDocument();
    expect(screen.getByText("acme/gadgets")).toBeInTheDocument();
    expect(screen.queryByText("acme/old")).toBeNull();
  });

  it("AC-87: each row shows repository, target, status, agent version, workflow format version and the last run", () => {
    show([installation({ agent_version: 4, workflow_format_version: 2, last_run_status: "failed", last_run_at: "2026-12-17T10:00:00Z" })]);
    const row = screen.getByText("acme/widgets").closest("tr,li,[role='row']") as HTMLElement;
    expect(row).toHaveTextContent(/GitHub Actions|gha/i);
    expect(row).toHaveTextContent(/v?4\b/);
    expect(row).toHaveTextContent(/\b2\b/);
    expect(row).toHaveTextContent(/failed/i);
    expect(within(row).getByText(/active/i)).toBeInTheDocument();
    expect(row.querySelector("time[datetime='2026-12-17T10:00:00Z']")).not.toBeNull();
  });

  it("AC-87 / AC-42: a manual installation is labelled \"Manual — install the files yourself\"", () => {
    show([installation({ status: "manual", pr_url: null, pr_number: null })]);
    expect(screen.getByText("Manual — install the files yourself")).toBeInTheDocument();
  });

  it("AC-87: an outdated installation carries an outdated badge", () => {
    show([installation({ status: "outdated" })]);
    expect(screen.getByText(/outdated/i)).toBeInTheDocument();
  });

  it("AC-37: a pending_pr installation links to its pull request", () => {
    show([installation({ status: "pending_pr", pr_url: "https://github.com/acme/widgets/pull/31", pr_number: 31 })]);
    expect(screen.getByRole("link", { name: /31|pull request/i })).toHaveAttribute("href", "https://github.com/acme/widgets/pull/31");
  });

  it("AC-88: the header counts only active installations", () => {
    show([installation({ id: "1", status: "active" }), installation({ id: "2", repo: "a/b", status: "active" }), installation({ id: "3", repo: "a/c", status: "outdated" }), installation({ id: "4", repo: "a/d", status: "manual" }), installation({ id: "5", repo: "a/e", status: "pending_pr" })]);
    expect(screen.getByText("Active in 2 repos")).toBeInTheDocument();
  });

  it("AC-88: zero active installations reads \"Active in 0 repos\"", () => {
    show([installation({ status: "pending_pr" })]);
    expect(screen.getByText("Active in 0 repos")).toBeInTheDocument();
  });
});

describe("runs list (AC-89)", () => {
  it("AC-89: lists this agent's runs newest first with the shared columns and no agent column", () => {
    show([installation()], [
      ciRun({ id: "new", pr_number: 21, ran_at: "2026-12-17T12:00:00Z" }),
      ciRun({ id: "old", pr_number: 20, ran_at: "2026-12-16T12:00:00Z" }),
    ]);
    const rows = screen.getAllByRole("row").filter((r) => /#2[01]|\b2[01]\b/.test(r.textContent ?? ""));
    expect(rows[0]).toHaveTextContent("21");
    expect(rows[1]).toHaveTextContent("20");
    expect(screen.queryByRole("columnheader", { name: /^agent$/i })).toBeNull();
    expect(screen.getByRole("columnheader", { name: new RegExp(msg("runs.table.cost")) })).toBeInTheDocument();
  });

  it("AC-89: a run with unknown verdict is shown as unknown, never pass", () => {
    show([installation()], [ciRun({ execution_status: "failed", verdict: null, error_code: "artifact_invalid", status: "failed" })]);
    const row = screen.getAllByRole("row").at(-1)!;
    expect(row).toHaveTextContent(/unknown/i);
    expect(row).not.toHaveTextContent(/\bpass\b/i);
  });
});

describe("Add repository and Update CI config (AC-90, AC-49)", () => {
  it("AC-90: \"+ Add repository\" opens the Export Wizard", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /\+ Add repository/ }));
    expect(screen.getByRole("dialog")).toHaveTextContent("wizard for ag1");
  });

  it("AC-1: \"Add to CI\" opens the Export Wizard when the agent has no installation yet", () => {
    show([], []);
    fireEvent.click(screen.getByRole("button", { name: "Add to CI" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("AC-49: a partial failure shows per-repository results and \"n of m updated\", never a global success", async () => {
    h.update = mutation<CiUpdateResult>({
      results: [
        { installation_id: "i1", repo: "acme/widgets", ok: true, status: "pending_pr", pr_url: "https://github.com/acme/widgets/pull/40", error_code: null, message: null },
        { installation_id: "i2", repo: "acme/gadgets", ok: false, status: "error", pr_url: null, error_code: "github_forbidden", message: "token lacks workflow scope" },
      ],
      updated: 1, total: 2,
    });
    show([installation({ status: "outdated" }), installation({ id: "i2", repo: "acme/gadgets", status: "outdated" })]);
    fireEvent.click(screen.getByRole("button", { name: /Update CI config/ }));
    await waitFor(() => expect(screen.getByText("1 of 2 updated")).toBeInTheDocument());
    expect(screen.getByText(/github_forbidden|token lacks workflow scope/)).toBeInTheDocument();
    expect(screen.queryByText(msg("ciTab.updateSuccess"))).toBeNull();
  });

  it("AC-49: when every repository updates, the success message is shown", async () => {
    h.update = mutation<CiUpdateResult>({ results: [{ installation_id: "i1", repo: "acme/widgets", ok: true, status: "pending_pr", pr_url: null, error_code: null, message: null }], updated: 1, total: 1 });
    show([installation({ status: "outdated" })]);
    fireEvent.click(screen.getByRole("button", { name: /Update CI config/ }));
    await waitFor(() => expect(screen.getByText(msg("ciTab.updateSuccess"))).toBeInTheDocument());
  });
});

describe("Fail CI on (AC-54, AC-55)", () => {
  it("AC-54: shows never, critical, warning, any with the agent's current value selected", () => {
    show();
    const sel = screen.getByRole("combobox", { name: /Fail CI on/i }) as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["never", "critical", "warning", "any"]);
    expect(sel.value).toBe("critical");
  });

  it("AC-54: changing it saves ci_fail_on through the agent update", () => {
    show();
    fireEvent.change(screen.getByRole("combobox", { name: /Fail CI on/i }), { target: { value: "never" } });
    expect(h.agentUpdate.mutate).toHaveBeenCalledWith({ id: "ag1", patch: { ci_fail_on: "never" } }, expect.anything());
  });

  it("AC-54: shows the policy-verdict help text (with never the verdict is always pass)", () => {
    show();
    const help = screen.getByText(msg("failOn.verdictHelp"));
    expect(help.textContent).toMatch(/policy/i);
    expect(help.textContent).toMatch(/never/);
    expect(help.textContent).toMatch(/pass/i);
  });

  it("AC-55: an outdated installation shows the hint to run Update CI config", () => {
    show([installation({ status: "outdated" })]);
    expect(screen.getByText(msg("ciTab.outdatedHint"))).toBeInTheDocument();
  });

  it("AC-55: no hint while every installation is current", () => {
    show([installation({ status: "active" })]);
    expect(screen.queryByText(msg("ciTab.outdatedHint"))).toBeNull();
  });
});

describe("sync error banner (AC-82)", () => {
  it("AC-82: a failed sync shows the error code, the failure time and the last successful sync time", () => {
    h.sync = syncOf({ status: "error", error_code: "github_unavailable", last_error_at: "2026-12-17T11:30:00Z", last_success_at: "2026-12-17T09:00:00Z" });
    show();
    const banner = screen.getByRole("alert");
    expect(banner).toHaveTextContent("github_unavailable");
    expect(banner.querySelector("time[datetime='2026-12-17T11:30:00Z']")).not.toBeNull();
    expect(banner.querySelector("time[datetime='2026-12-17T09:00:00Z']")).not.toBeNull();
  });

  it("AC-82: no banner while the sync is healthy", () => {
    show();
    expect(screen.getByText("acme/widgets")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
