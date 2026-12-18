import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => ({ compare: { current: { data: undefined, isLoading: false, isError: false } as Record<string, unknown> } }));
vi.mock("@/lib/hooks/eval", () => ({ useEvalCompare: () => h.compare.current }));

import { RecentRunsTable } from "./RecentRunsTable";

/** Recent runs table + compare modal (spec AC-34, AC-35, AC-41). */

const run = (over: Record<string, unknown> = {}) => ({
  id: "r7", agent_id: "ag1", scope: "all", status: "succeeded", provider: "openai", model: "gpt-4.1", agent_version: 7,
  dataset_version: "d7d7d7d7", config_version: "c7c7c7c7", cases_total: 20, cases_done: 20, cases_passed: 17, errored_cases: 0,
  recall: 0.82, precision: 0.91, grounding_pass_rate: 0.95, invalid_citations: 0, tp: 1, fp: 0, fn: 0, cost_usd: 0.23,
  tokens_in: 1, tokens_out: 1, duration_ms: 1, error: null, created_at: "2026-12-01T09:14:00Z", started_at: null, finished_at: null, ...over,
});
const RUNS = [
  run(),
  run({ id: "r6", agent_version: 6, config_version: "c6c6c6c6", dataset_version: "d6d6d6d6", model: "gpt-4o", errored_cases: 2, cases_passed: 14, cases_total: 20, recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94, cost_usd: 0.21, created_at: "2026-11-30T09:14:00Z" }),
  run({ id: "r5", agent_version: 5, config_version: "c5c5c5c5", dataset_version: "d5d5d5d5", cases_passed: 16, recall: 0.8, created_at: "2026-11-29T09:14:00Z" }),
];
const COMPARE = {
  a: run({ id: "r6", agent_version: 6, model: "gpt-4o", config_version: "c6c6c6c6", dataset_version: "d6d6d6d6", recall: 0.78, precision: 0.93, grounding_pass_rate: 0.94, cost_usd: 0.21 }),
  b: run(),
  a_config: { provider: "openai", model: "gpt-4o", system_prompt: "You are a reviewer.\nReturn at most 5 findings ranked by severity.\nCite file and line.", output_schema: null, strategy: "single-pass", skills: [] },
  b_config: { provider: "openai", model: "gpt-4.1", system_prompt: "You are a reviewer.\nReturn at most 3 findings ranked by severity.\nCite file and line.", output_schema: null, strategy: "single-pass", skills: [] },
  config_changed: true,
  deltas: { recall: 0.04, precision: -0.02, grounding_pass_rate: 0.01, invalid_citations: 0, cost_usd: 0.02 },
  per_case: [],
  warnings: [] as string[],
};

beforeEach(() => {
  h.compare.current = { data: COMPARE, isLoading: false, isError: false };
});
afterEach(cleanup);

const table = () => renderWithIntl(<RecentRunsTable runs={RUNS as never} />);
const boxes = () => screen.queryAllByRole("checkbox");
const compareBtn = () => screen.queryByRole("button", { name: /^compare/i });
const selectTwo = () => {
  expect(boxes()).toHaveLength(3);
  fireEvent.click(boxes()[0]!);
  fireEvent.click(boxes()[1]!);
};

describe("AC-35 table columns and rows", () => {
  it("AC-35 has a column for every field the spec lists", () => {
    table();
    for (const name of [/ran at/i, /version/i, /config/i, /dataset/i, /model/i, /recall/i, /precision/i, /grounding/i, /pass/i, /cost/i]) {
      // each header exists
      expect({ name: String(name), found: screen.queryAllByRole("columnheader", { name }).length > 0 }).toEqual({ name: String(name), found: true });
    }
  });

  it("AC-35 renders agent version, config and dataset versions, model, pass n/m and cost per run", () => {
    table();
    // runs may legitimately share a model and cost, so each value is asserted inside its own row
    const rows = screen.queryAllByRole("row");
    const row = (v: string) => rows.find((r) => within(r).queryByText(v) !== null);
    // v7 row
    const v7 = row("v7");
    expect(v7).toBeDefined();
    expect(within(v7!).queryByText("c7c7c7c7")).not.toBeNull();
    expect(within(v7!).queryByText("d7d7d7d7")).not.toBeNull();
    expect(within(v7!).queryByText("gpt-4.1")).not.toBeNull();
    expect(within(v7!).queryByText(/17\s*\/\s*20/)).not.toBeNull();
    expect(within(v7!).queryByText(/\$0\.23/)).not.toBeNull();
    // a second model, in the v6 row
    expect(within(row("v6")!).queryByText("gpt-4o")).not.toBeNull();
    // the v5 run shares model and cost with v7 and still shows them in its own row
    const v5 = row("v5");
    expect(v5).toBeDefined();
    expect(within(v5!).queryByText("gpt-4.1")).not.toBeNull();
    expect(within(v5!).queryByText(/\$0\.23/)).not.toBeNull();
  });

  it("AC-35 marks only the run with errored cases by a warning", () => {
    table();
    const rows = screen.queryAllByRole("row");
    const row = (v: string) => rows.find((r) => within(r).queryByText(v) !== null);
    // the v6 run had errors
    expect(row("v6")).toBeDefined();
    expect(within(row("v6")!).queryByLabelText(/error|warning/i)).not.toBeNull();
    // the v7 run is clean
    expect(row("v7")).toBeDefined();
    expect(within(row("v7")!).queryByLabelText(/error|warning/i)).toBeNull();
  });
});

describe("AC-34 selecting two runs and comparing", () => {
  it("AC-34 keeps Compare disabled until exactly two rows are selected", () => {
    table();
    expect(compareBtn()).not.toBeNull();
    // nothing selected
    expect(compareBtn()).toBeDisabled();
    expect(boxes()).toHaveLength(3);
    fireEvent.click(boxes()[0]!);
    // one selected
    expect(compareBtn()).toBeDisabled();
    fireEvent.click(boxes()[1]!);
    // two selected
    expect(compareBtn()).toBeEnabled();
  });

  it("AC-34 opens the compare modal with deltas, model, versions and a line diff of the prompts", () => {
    table();
    selectTwo();
    expect(compareBtn()).not.toBeNull();
    fireEvent.click(compareBtn()!);
    const dialog = screen.queryByRole("dialog");
    // the modal
    expect(dialog).not.toBeNull();
    const d = within(dialog!);
    // the four metric cards
    expect(d.queryByText(/^recall$/i)).not.toBeNull();
    expect(d.queryByText(/^precision$/i)).not.toBeNull();
    expect(d.queryByText(/grounding pass rate/i)).not.toBeNull();
    expect(d.queryByText(/^cost$/i)).not.toBeNull();
    // model, agent version, config and dataset versions of both runs
    expect(d.queryAllByText(/gpt-4o/).length).toBeGreaterThan(0);
    expect(d.queryAllByText(/gpt-4\.1/).length).toBeGreaterThan(0);
    expect(d.queryAllByText(/v6/).length).toBeGreaterThan(0);
    expect(d.queryAllByText(/v7/).length).toBeGreaterThan(0);
    expect(d.queryAllByText(/c6c6c6c6/).length).toBeGreaterThan(0);
    expect(d.queryAllByText(/d7d7d7d7/).length).toBeGreaterThan(0);
    // line diff: the changed line shows both versions, the unchanged line shows
    expect(d.queryByText(/Return at most 5 findings ranked by severity\./)).not.toBeNull();
    expect(d.queryByText(/Return at most 3 findings ranked by severity\./)).not.toBeNull();
    expect(d.queryAllByText(/Cite file and line\./).length).toBeGreaterThan(0);
  });

  it("AC-34 shows one visible warning for every entry of warnings[]", () => {
    h.compare.current = { data: { ...COMPARE, warnings: ["dataset_mismatch", "scope_mismatch", "errors_in_a", "errors_in_b"] }, isLoading: false, isError: false };
    table();
    selectTwo();
    expect(compareBtn()).not.toBeNull();
    fireEvent.click(compareBtn()!);
    const list = screen.queryByRole("list", { name: /warning/i });
    // a labelled warnings list
    expect(list).not.toBeNull();
    // four entries, four warnings
    expect(within(list!).queryAllByRole("listitem")).toHaveLength(4);
  });

  it("AC-34 shows no warnings list and never a Promote action for comparable runs", () => {
    table();
    selectTwo();
    expect(compareBtn()).not.toBeNull();
    fireEvent.click(compareBtn()!);
    // the modal is open
    expect(screen.queryByRole("dialog")).not.toBeNull();
    // nothing to warn about
    expect(screen.queryByRole("list", { name: /warning/i })).toBeNull();
    // out of scope by user decision
    expect(screen.queryByText(/promote/i)).toBeNull();
  });

  it("AC-41 the compare modal has loading and error states", () => {
    h.compare.current = { data: undefined, isLoading: true, isError: false };
    table();
    selectTwo();
    expect(compareBtn()).not.toBeNull();
    fireEvent.click(compareBtn()!);
    // loading
    expect(within(screen.queryByRole("dialog")!).queryAllByText(/loading/i).length).toBeGreaterThan(0);
    cleanup();
    h.compare.current = { data: undefined, isLoading: false, isError: true };
    table();
    selectTwo();
    fireEvent.click(compareBtn()!);
    // error
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(within(screen.queryByRole("dialog")!).queryAllByText(/couldn.?t|failed|error/i).length).toBeGreaterThan(0);
  });

  it("AC-41 the table shows an empty state for no runs", () => {
    renderWithIntl(<RecentRunsTable runs={[]} />);
    // text, not a blank table
    expect(screen.queryAllByText(/no (eval )?runs/i).length).toBeGreaterThan(0);
  });
});

describe("agent column and metric bars", () => {
  it("shows the agent name per run only when the feed carries it", () => {
    const named = RUNS.map((r, i) => ({ ...r, agent_name: i === 0 ? "Security Reviewer" : "Performance Reviewer" }));
    renderWithIntl(<RecentRunsTable runs={named as never} />);
    expect(screen.queryAllByRole("columnheader", { name: /agent/i })).toHaveLength(1);
    const rows = screen.queryAllByRole("row");
    expect(within(rows.find((r) => within(r).queryByText("v7") !== null)!).queryByText("Security Reviewer")).not.toBeNull();
    expect(within(rows.find((r) => within(r).queryByText("v6") !== null)!).queryByText("Performance Reviewer")).not.toBeNull();
    cleanup();
    table();
    expect(screen.queryAllByRole("columnheader", { name: /agent/i })).toHaveLength(0);
  });

  it("draws a metric-coloured bar next to each percentage, none for a missing value", () => {
    const { container } = renderWithIntl(<RecentRunsTable runs={[run({ precision: null })] as never} />);
    const bars = [...container.querySelectorAll("tbody td div > div")].map((b) => (b as HTMLElement).style.background);
    expect(bars).toEqual(["var(--accent)", "var(--warn)"]);
    expect(screen.queryByText("82")).not.toBeNull();
  });
});
