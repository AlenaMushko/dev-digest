import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => {
  const q = (data: unknown, extra: Record<string, unknown> = {}) => ({ data, isLoading: false, isError: false, error: null, refetch: () => {}, ...extra });
  const mut = (result: unknown = {}) => ({
    mutate: vi.fn((_v?: unknown, o?: { onSuccess?: (r: unknown, v: unknown, c: unknown) => void }) => o?.onSuccess?.(result, _v, undefined)),
    mutateAsync: vi.fn(async () => result),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  });
  return {
    q,
    state: {
      cases: q([]) as unknown,
      dashboard: q(undefined) as unknown,
      runs: q([]) as unknown,
      run: q(undefined) as unknown,
    },
    start: mut({ run_id: "run-1", status: "queued" }),
    del: mut(),
    save: mut(),
    mut,
  };
});
vi.mock("@/lib/hooks/eval", () => ({
  useEvalCases: () => h.state.cases,
  useEvalDashboard: () => h.state.dashboard,
  useEvalRuns: () => h.state.runs,
  useEvalRun: () => h.state.run,
  useStartEvalRun: () => h.start,
  useDeleteEvalCase: () => h.del,
  useSaveEvalCase: () => h.save,
  useEvalCompare: () => h.q(undefined),
  useEvalCaseDraft: () => h.q(undefined),
}));

import { EvalsTab } from "./EvalsTab";
import { VALID_TABS } from "../../constants";

/**
 * Evals tab (spec AC-30, AC-36, AC-38, AC-41, plus the delete confirmation of AC-42).
 * Fixture mirrors design 8: five cases, 3 passing, one failing, one never run.
 */

const exp = (severity: string, category: string) => [{ expect: "must_find", file: "src/a.ts", start_line: 1, severity, category }];
const item = (name: string, expected_output: unknown[], last_result: unknown) => ({
  id: `id-${name}`, owner_kind: "agent", owner_id: "ag1", name, input_diff: "", input_files: null, input_meta: null,
  expected_output, notes: null, source_finding_id: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", last_result,
});
const res = (status: string, expected: number, got: number) => ({ run_id: "r", status, expected, got, duration_ms: 1000, cost_usd: 0.01 });
const CASES = [
  item("stripe-key-leak", exp("CRITICAL", "security"), res("pass", 1, 1)),
  item("ssrf-webhook", exp("CRITICAL", "security"), res("pass", 1, 1)),
  item("missing-retry-after", exp("WARNING", "bug"), res("fail", 1, 0)),
  item("clean-refactor-no-flags", [], res("pass", 0, 0)),
  item("service-role-in-client", exp("CRITICAL", "security"), null),
];
const run = (over: Record<string, unknown> = {}) => ({
  id: "run-9", agent_id: "ag1", scope: "all", status: "succeeded", provider: "openai", model: "gpt-4.1", agent_version: 7,
  dataset_version: "aaaaaaaa", config_version: "cccccccc", cases_total: 20, cases_done: 20, cases_passed: 17, errored_cases: 0,
  recall: 0.82, precision: 0.91, grounding_pass_rate: 0.95, invalid_citations: 0, tp: 1, fp: 0, fn: 0, cost_usd: 0.23,
  tokens_in: 1, tokens_out: 1, duration_ms: 1, error: null, created_at: "2026-12-01T10:00:00Z", started_at: null, finished_at: null, ...over,
});
const dash = (over: Record<string, unknown> = {}) => ({
  kind: "agent", agent_id: "ag1", agent_name: "Security Reviewer", cases_total: 5, current: run(),
  delta: { recall: 0.04, precision: -0.02, grounding_pass_rate: 0.01 }, delta_reason: null, alert: null, trend: [], recent_runs: [run()], ...over,
});

beforeEach(() => {
  h.state.cases = h.q(CASES);
  h.state.dashboard = h.q(dash());
  h.state.runs = h.q([run()]);
  h.state.run = h.q(undefined);
  h.start.mutate.mockClear();
  h.start.mutateAsync.mockClear();
  h.del.mutate.mockClear();
  h.del.mutateAsync.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const view = () => renderWithIntl(<EvalsTab agentId="ag1" />);
const runAll = () => screen.queryByRole("button", { name: /run all evals/i });

describe("AC-36 Evals tab content", () => {
  it("AC-36 is a tab of the agent editor selected by ?tab=evals", () => {
    // the editor knows the tab id
    expect(VALID_TABS).toContain("evals");
  });

  it("AC-36 shows the four metric cards with Grounding pass rate, not Citation accuracy", () => {
    view();
    // card labels
    expect(screen.queryByText(/^recall$/i)).not.toBeNull();
    expect(screen.queryByText(/^precision$/i)).not.toBeNull();
    expect(screen.queryByText(/grounding pass rate/i)).not.toBeNull();
    expect(screen.queryByText(/traces passed/i)).not.toBeNull();
    // the template label is gone
    expect(screen.queryByText(/citation accuracy/i)).toBeNull();
    // values of the current run
    expect(screen.queryAllByText(/\b82\b/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/17\s*\/\s*20/)).not.toBeNull();
  });

  it("AC-36 AC-50 shows a dash instead of a delta when the run is not comparable", () => {
    h.state.dashboard = h.q(dash({ delta: null, delta_reason: "dataset_changed" }));
    view();
    // the cards are there
    expect(screen.queryByText(/grounding pass rate/i)).not.toBeNull();
    // one dash per metric delta
    expect(screen.queryAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("AC-36 lists each case with expected/got, a severity chip or empty [], and never run", () => {
    view();
    for (const n of ["stripe-key-leak", "ssrf-webhook", "missing-retry-after", "clean-refactor-no-flags", "service-role-in-client"]) {
      // every case name is listed
      expect(screen.queryByText(n)).not.toBeNull();
    }
    // design 8 wording
    expect(screen.queryAllByText(/expected 1 finding, got 1/i).length).toBe(2);
    expect(screen.queryByText(/expected 1 finding, got 0/i)).not.toBeNull();
    expect(screen.queryByText(/expected 0 findings, got 0/i)).not.toBeNull();
    // a case that never ran
    expect(screen.queryByText(/never run/i)).not.toBeNull();
    // chips: first expectation's severity and category, or empty []
    expect(screen.queryAllByText(/CRITICAL\W+security/i).length).toBe(3);
    expect(screen.queryByText(/WARNING\W+bug/i)).not.toBeNull();
    expect(screen.queryByText(/empty \[\]/i)).not.toBeNull();
  });

  it("AC-36 shows the passing / total badge counting only passing latest results", () => {
    view();
    // stripe, ssrf and clean pass; the failing and never-run cases do not
    expect(screen.queryByText(/3\s*\/\s*5\s*passing/i)).not.toBeNull();
  });

  it("AC-36 has Run all evals (N) with the case count, New eval case and a dashboard link", () => {
    view();
    // N is visible before the run starts
    expect(screen.queryByRole("button", { name: /run all evals \(5\)/i })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /new eval case/i })).not.toBeNull();
    const link = screen.queryByRole("link", { name: /view full dashboard/i });
    // link to this agent's dashboard
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe("/eval/ag1");
  });

  it("AC-36 Run all evals starts a run for all cases (no case_id)", () => {
    view();
    expect(runAll()).not.toBeNull();
    fireEvent.click(runAll()!);
    // one start
    const calls = [...h.start.mutate.mock.calls, ...h.start.mutateAsync.mock.calls];
    expect(calls).toHaveLength(1);
    // without a case id
    expect((calls[0]?.[0] as { case_id?: string } | undefined)?.case_id).toBeUndefined();
  });

  it("AC-36 New eval case opens the case modal", () => {
    view();
    expect(screen.queryByRole("button", { name: /new eval case/i })).not.toBeNull();
    fireEvent.click(screen.queryByRole("button", { name: /new eval case/i })!);
    // the modal
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("AC-36 shows the run history table", () => {
    view();
    // the Recent runs table is part of the tab
    expect(screen.queryByRole("table")).not.toBeNull();
    expect(screen.queryByText(/recent runs/i)).not.toBeNull();
  });
});

describe("AC-42 delete confirmation", () => {
  const delButtons = () => screen.queryAllByRole("button", { name: /delete/i });
  const calls = () => h.del.mutate.mock.calls.length + h.del.mutateAsync.mock.calls.length;

  it("AC-42 asks before deleting and deletes only after the user confirms", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    view();
    // one delete action per case
    expect(delButtons()).toHaveLength(5);
    fireEvent.click(delButtons()[0]!);
    if (confirm.mock.calls.length === 0) {
      // in-app confirmation instead of window.confirm: nothing is deleted yet
      expect(calls()).toBe(0);
      const dialog = screen.queryByRole("alertdialog") ?? screen.queryByRole("dialog");
      expect(dialog).not.toBeNull();
      const ok = Array.from(dialog!.querySelectorAll("button")).find((b) => /delete|confirm|yes/i.test(b.textContent ?? ""));
      expect(ok).toBeDefined();
      fireEvent.click(ok!);
    }
    // exactly one deletion, of the first case
    expect(calls()).toBe(1);
    const vars = (h.del.mutate.mock.calls[0] ?? h.del.mutateAsync.mock.calls[0])?.[0] as { caseId: string };
    expect(vars.caseId).toBe("id-stripe-key-leak");
  });

  it("AC-42 deletes nothing when the user cancels", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    view();
    expect(delButtons()).toHaveLength(5);
    fireEvent.click(delButtons()[0]!);
    if (confirm.mock.calls.length === 0) {
      const dialog = screen.queryByRole("alertdialog") ?? screen.queryByRole("dialog");
      expect(dialog).not.toBeNull();
      const cancel = Array.from(dialog!.querySelectorAll("button")).find((b) => /cancel|no/i.test(b.textContent ?? ""));
      expect(cancel).toBeDefined();
      fireEvent.click(cancel!);
    }
    // the case stays
    expect(calls()).toBe(0);
  });
});

describe("AC-38 active run", () => {
  it("AC-38 shows done/total progress and disables the run buttons while a run is running", () => {
    h.state.runs = h.q([run({ id: "run-active", status: "running", cases_done: 2, cases_total: 5, recall: null, precision: null, grounding_pass_rate: null })]);
    h.state.run = h.q(run({ id: "run-active", status: "running", cases_done: 2, cases_total: 5, results: [] }));
    view();
    // the run action exists, and is off
    expect(runAll()).not.toBeNull();
    expect(runAll()).toBeDisabled();
    // progress done/total
    expect(screen.queryByText(/2\s*\/\s*5/)).not.toBeNull();
    // per-case run buttons are off as well
    const perCase = screen.queryAllByRole("button", { name: /^run /i }).filter((b) => !/run all evals/i.test(b.textContent ?? ""));
    expect(perCase.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("AC-38 re-enables the run buttons and drops the progress when the run is terminal", () => {
    h.state.run = h.q(run({ status: "succeeded", results: [] }));
    view();
    expect(runAll()).not.toBeNull();
    expect(runAll()).toBeEnabled();
    // no progress line for a finished run
    expect(screen.queryByText(/20\s*\/\s*20/)).toBeNull();
  });
});

describe("AC-30 scoring limits", () => {
  it("AC-30 shows the scoring limits help text", () => {
    view();
    // the first documented limit: incomplete labelling inflates false positives
    expect(screen.queryAllByText(/labell?ing/i).length).toBeGreaterThan(0);
    // and the Files-tab limit is not required here, but precision wording must be
    expect(screen.queryAllByText(/false positive|FP/i).length).toBeGreaterThan(0);
  });
});

describe("AC-41 states and strings", () => {
  it("AC-41 renders a loading state instead of the case list", () => {
    h.state.cases = h.q(undefined, { isLoading: true });
    view();
    // loading text
    expect(screen.queryAllByText(/loading/i).length).toBeGreaterThan(0);
    // no stale list
    expect(screen.queryByText("stripe-key-leak")).toBeNull();
  });

  it("AC-41 renders an error state", () => {
    h.state.cases = h.q(undefined, { isError: true, error: new Error("boom") });
    view();
    // error text
    expect(screen.queryAllByText(/couldn.?t load|failed|error/i).length).toBeGreaterThan(0);
    expect(screen.queryByText("stripe-key-leak")).toBeNull();
  });

  it("AC-41 renders an empty state that still lets the user add a case", () => {
    h.state.cases = h.q([]);
    view();
    // empty-state text
    expect(screen.queryAllByText(/no eval cases/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /new eval case/i })).not.toBeNull();
  });

  it("AC-41 resolves every string through messages (no raw keys)", () => {
    view();
    expect(screen.queryByText("stripe-key-leak")).not.toBeNull();
    // a missing key renders as its dotted path
    expect(document.body.textContent).not.toMatch(/\b(?:eval|evals|agents|common)\.[A-Za-z]+\.[A-Za-z.]+/);
  });
});
