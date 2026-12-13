import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => {
  const q = (data: unknown, extra: Record<string, unknown> = {}) => ({ data, isLoading: false, isError: false, error: null, refetch: () => {}, ...extra });
  return { q, all: { current: undefined as unknown }, agent: { current: undefined as unknown } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/eval",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/eval", () => ({
  useEvalDashboard: (agentId?: string) => (agentId ? h.agent.current : h.all.current),
  useEvalCompare: () => h.q(undefined),
  useEvalRuns: () => h.q([]),
  useEvalCases: () => h.q([]),
  useEvalRun: () => h.q(undefined),
  useStartEvalRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/hooks/agents", async (orig) => ({
  ...((await orig()) as object),
  useAgents: () => h.q([{ id: "ag1", name: "Security Reviewer" }, { id: "ag2", name: "Performance Reviewer" }]),
}));

import { EvalDashboardView } from "./_components/EvalDashboardView";
import { AgentDashboardView } from "./_components/AgentDashboardView";

/** Eval Dashboard pages (spec AC-37, AC-32 banner, AC-41). */

const run = (over: Record<string, unknown> = {}) => ({
  id: "r7", agent_id: "ag1", scope: "all", status: "succeeded", provider: "openai", model: "gpt-4.1", agent_version: 7,
  dataset_version: "d7d7d7d7", config_version: "c7c7c7c7", cases_total: 20, cases_done: 20, cases_passed: 17, errored_cases: 0,
  recall: 0.82, precision: 0.91, grounding_pass_rate: 0.95, invalid_citations: 0, tp: 1, fp: 0, fn: 0, cost_usd: 0.23,
  tokens_in: 1, tokens_out: 1, duration_ms: 1, error: null, created_at: "2026-12-01T09:14:00Z", started_at: null, finished_at: null, ...over,
});
const ALL = {
  kind: "all",
  agents: [
    { agent_id: "ag1", agent_name: "Security Reviewer", model: "gpt-4.1", cases_total: 20, last_run: run(), delta: null, delta_reason: "no_previous", trend: [] },
    { agent_id: "ag2", agent_name: "Performance Reviewer", model: "gpt-4o", cases_total: 18, last_run: run({ id: "p4", agent_id: "ag2", agent_version: 4, cases_passed: 13, cases_total: 18, recall: 0.74, precision: 0.88, grounding_pass_rate: 0.9 }), delta: null, delta_reason: "no_previous", trend: [] },
  ],
  recent_runs: [{ ...run(), agent_name: "Security Reviewer" }, { ...run({ id: "p4", agent_id: "ag2", agent_version: 4 }), agent_name: "Performance Reviewer" }],
};
const AGENT = (over: Record<string, unknown> = {}) => ({
  kind: "agent", agent_id: "ag1", agent_name: "Security Reviewer", cases_total: 3, current: run(),
  delta: { recall: 0.04, precision: -0.02, grounding_pass_rate: 0.01 }, delta_reason: null,
  alert: { metrics: ["precision"], text: "Precision dipped by 0.02 between v6 and v7" },
  trend: [{ run_id: "r6", ran_at: "2026-11-30T09:14:00Z", agent_version: 6, recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94 }, { run_id: "r7", ran_at: "2026-12-01T09:14:00Z", agent_version: 7, recall: 0.82, precision: 0.91, grounding_pass_rate: 0.95 }],
  recent_runs: [run(), run({ id: "r6", agent_version: 6 })], ...over,
});

beforeEach(() => {
  h.all.current = h.q(ALL);
  h.agent.current = h.q(AGENT());
});
afterEach(cleanup);

describe("AC-37 all-agents dashboard", () => {
  it("AC-37 shows one row per agent with last version, pass count and the three metrics", () => {
    renderWithIntl(<EvalDashboardView />);
    // both agents
    expect(screen.queryAllByText("Security Reviewer").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Performance Reviewer").length).toBeGreaterThan(0);
    // last run version and pass count
    expect(screen.queryAllByText("v7").length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/17\s*\/\s*20/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/13\s*\/\s*18/).length).toBeGreaterThan(0);
    // metric labels use Grounding pass rate
    expect(screen.queryAllByText(/grounding/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/citation accuracy/i)).toBeNull();
  });

  it("AC-37 has a Recent eval runs table and links a row to the agent dashboard", () => {
    renderWithIntl(<EvalDashboardView />);
    // the cross-agent table
    expect(screen.queryByText(/recent eval runs/i)).not.toBeNull();
    const link = screen.queryAllByRole("link").find((l) => l.getAttribute("href") === "/eval/ag1");
    // a row opens the single-agent dashboard
    expect(link).toBeDefined();
  });

  it("AC-37 has no Run all agents action", () => {
    renderWithIntl(<EvalDashboardView />);
    // the page rendered
    expect(screen.queryAllByText("Security Reviewer").length).toBeGreaterThan(0);
    // out of scope by user decision
    expect(screen.queryByText(/run all agents/i)).toBeNull();
  });

  it("AC-41 has loading, error and empty states", () => {
    h.all.current = h.q(undefined, { isLoading: true });
    renderWithIntl(<EvalDashboardView />);
    // loading
    expect(screen.queryAllByText(/loading/i).length).toBeGreaterThan(0);
    cleanup();
    h.all.current = h.q(undefined, { isError: true, error: new Error("x") });
    renderWithIntl(<EvalDashboardView />);
    // error
    expect(screen.queryAllByText(/couldn.?t load|failed|error/i).length).toBeGreaterThan(0);
    cleanup();
    h.all.current = h.q({ kind: "all", agents: [], recent_runs: [] });
    renderWithIntl(<EvalDashboardView />);
    // empty
    expect(screen.queryAllByText(/no (agents|eval|runs)/i).length).toBeGreaterThan(0);
  });
});

describe("AC-37 / AC-32 single-agent dashboard", () => {
  it("AC-37 has Run eval (N) with the case count and no Run all agents", () => {
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    // N visible before the run starts
    expect(screen.queryByRole("button", { name: /run eval \(3\)/i })).not.toBeNull();
    // out of scope by user decision
    expect(screen.queryByText(/run all agents/i)).toBeNull();
  });

  it("AC-32 shows the regression alert text when the API sets one", () => {
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    // the banner carries the server's text verbatim
    expect(screen.queryByText("Precision dipped by 0.02 between v6 and v7")).not.toBeNull();
  });

  it("AC-32 shows no alert and dashes for deltas when runs are not comparable", () => {
    h.agent.current = h.q(AGENT({ alert: null, delta: null, delta_reason: "dataset_changed" }));
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    // the page rendered
    expect(screen.queryByRole("button", { name: /run eval/i })).not.toBeNull();
    // no banner
    expect(screen.queryByText(/dipped/i)).toBeNull();
    // delta placeholders
    expect(screen.queryAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("AC-41 survives an agent without runs and has loading and error states", () => {
    h.agent.current = h.q(AGENT({ current: null, delta: null, delta_reason: "no_previous", alert: null, trend: [], recent_runs: [] }));
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    // still usable: Run eval is offered
    expect(screen.queryByRole("button", { name: /run eval/i })).not.toBeNull();
    cleanup();
    h.agent.current = h.q(undefined, { isLoading: true });
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    expect(screen.queryAllByText(/loading/i).length).toBeGreaterThan(0);
    cleanup();
    h.agent.current = h.q(undefined, { isError: true, error: new Error("x") });
    renderWithIntl(<AgentDashboardView agentId="ag1" />);
    expect(screen.queryAllByText(/couldn.?t load|failed|error/i).length).toBeGreaterThan(0);
  });
});
