import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => {
  const q = (data: unknown, extra: Record<string, unknown> = {}) => ({ data, isLoading: false, isError: false, error: null, refetch: () => {}, ...extra });
  const mut = (extra: Record<string, unknown> = {}) => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, ...extra });
  return { q, mut, state: {} as Record<string, unknown> };
});
vi.mock("@/lib/hooks/eval", () => ({
  useEvalCases: () => h.state.cases,
  useEvalDashboard: () => h.state.dashboard,
  useEvalRuns: () => h.state.runs,
  useEvalRun: () => h.q(undefined),
  useStartEvalRun: () => h.state.start,
  useDeleteEvalCase: () => h.state.del,
  useSaveEvalCase: () => h.mut(),
  useEvalCaseDraft: () => h.q(undefined),
}));

import { EvalsTab } from "./EvalsTab";

/** M-6 / AC-41: every request of the tab has a visible error state. */
const set = (over: Record<string, unknown>) => {
  h.state = { cases: h.q([]), dashboard: h.q(undefined), runs: h.q([]), start: h.mut(), del: h.mut(), ...over };
};
afterEach(cleanup);

describe("M-6 Evals tab error states", () => {
  it("shows an error, not an empty history, when the runs request failed", () => {
    set({ runs: h.q(undefined, { isError: true }) });
    renderWithIntl(<EvalsTab agentId="ag1" />);
    expect(screen.getByText(/couldn't load the run history/i)).toBeTruthy();
  });

  it("shows an error when the metrics request failed", () => {
    set({ dashboard: h.q(undefined, { isError: true }) });
    renderWithIntl(<EvalsTab agentId="ag1" />);
    expect(screen.getByText(/couldn't load the eval metrics/i)).toBeTruthy();
  });

  it("surfaces a failed run start and a failed delete", () => {
    set({
      start: h.mut({ isError: true, error: new Error("no_eval_cases") }),
      del: h.mut({ isError: true, error: new Error("boom") }),
    });
    renderWithIntl(<EvalsTab agentId="ag1" />);
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts.some((a) => /no_eval_cases/.test(a ?? ""))).toBe(true);
    expect(alerts.some((a) => /boom/.test(a ?? ""))).toBe(true);
  });
});
