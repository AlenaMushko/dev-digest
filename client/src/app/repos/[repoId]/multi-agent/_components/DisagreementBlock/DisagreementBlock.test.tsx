import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import type { AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentColumn, FindingGroup, FindingRecord, GroupTake, MultiAgentRun } from "@devdigest/shared";
import { DisagreementBlock } from "./DisagreementBlock";

const dir = join(process.cwd(), "messages", "en");
const all: Record<string, unknown> = {};
for (const f of readdirSync(dir)) if (f.endsWith(".json")) all[f.slice(0, -5)] = JSON.parse(readFileSync(join(dir, f), "utf8"));
const tr = createTranslator({
  locale: "en",
  messages: all as AbstractIntlMessages,
  onError: () => {},
  getMessageFallback: ({ namespace, key }) => `<<missing ${namespace}.${key}>>`,
});
const msg = (key: string, vars?: Record<string, string | number>) => (tr as (k: string, v?: unknown) => string)(key, vars);

afterEach(cleanup);

const finding = (o: Partial<FindingRecord>): FindingRecord => ({
  id: "f", severity: "WARNING", category: "bug", title: "T", file: "src/a.ts", start_line: 1, end_line: 2,
  rationale: "r", suggestion: null, confidence: 0.9, review_id: "rv", accepted_at: null, dismissed_at: null, ...o,
});
const col = (id: string, name: string, status: AgentColumn["status"] = "done", findings: FindingRecord[] = []): AgentColumn => ({
  run_id: id, agent_id: `ag-${id}`, agent_name: name, provider: "openai", model: "m", status, error: null, verdict: null,
  score: 70, summary: null, duration_ms: 1000, cost_usd: 0.01, findings,
});
const take = (c: AgentColumn, state: GroupTake["state"], o: Partial<GroupTake> = {}): GroupTake => ({
  run_id: c.run_id, agent_id: c.agent_id, agent_name: c.agent_name, state, severity: state === "flagged" ? "WARNING" : null,
  category: state === "flagged" ? "bug" : null, finding_ids: [], ...o,
});
const group = (id: string, title: string, kind: FindingGroup["kind"], takes: GroupTake[], o: Partial<FindingGroup> = {}): FindingGroup => ({
  id, file: "src/a.ts", start_line: 1, end_line: 2, title, kind,
  conflict_reasons: kind === "conflict" ? ["severity"] : [], pending: false, takes, ...o,
});
const A = col("rA", "Alpha"), B = col("rB", "Bravo");
const base = (o: Partial<MultiAgentRun>): MultiAgentRun => ({
  id: "mr1", pr_id: "pr1", pr_number: 1, ran_at: "2026-12-01T10:00:00Z", status: "done", completed_at: null, recovered_at: null,
  elapsed_ms: null, agent_count: 2, concurrency_limit: 4, global_concurrency_limit: 8, total_cost_usd: null,
  cost_status: "unknown", cost_known_count: 0, columns: [A, B], groups: [], ungrouped_finding_ids: [], ...o,
});
function mount(run: MultiAgentRun) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <DisagreementBlock run={run} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  expect(r.container.firstChild).not.toBeNull();
  return r;
}
const toggle = () => screen.getByRole("switch", { name: msg("runs.conflicts.onlyConflicts") });
const pos = (t: string) => screen.getByText(t, { exact: false });
const before = (a: string, b: string) => !!(pos(a).compareDocumentPosition(pos(b)) & Node.DOCUMENT_POSITION_FOLLOWING);

const GROUPS = [
  group("g1", "GapOne finding", "coverage_gap", [take(A, "flagged"), take(B, "did_not_flag")]),
  group("g2", "ConflictOne finding", "conflict", [take(A, "flagged"), take(B, "flagged", { severity: "CRITICAL" })]),
  group("g3", "AgreeOne finding", "agreement", [take(A, "flagged"), take(B, "flagged")]),
  group("g4", "ConflictTwo finding", "conflict", [take(A, "flagged"), take(B, "flagged", { category: "security" })], { conflict_reasons: ["category"] }),
  group("g5", "GapTwo finding", "coverage_gap", [take(A, "did_not_flag"), take(B, "flagged")]),
];

describe("DisagreementBlock", () => {
  it("AC-32 toggle off lists conflicts then coverage gaps in grouping order and hides agreements", () => {
    mount(base({ groups: GROUPS }));
    expect(screen.getByText(msg("runs.conflicts.title"))).toBeInTheDocument();
    expect(screen.queryByText(/AgreeOne/)).toBeNull();
    expect(before("ConflictOne", "ConflictTwo")).toBe(true);
    expect(before("ConflictTwo", "GapOne")).toBe(true);
    expect(before("GapOne", "GapTwo")).toBe(true);
  });

  it("AC-169 toggle on lists only the conflict groups", () => {
    mount(base({ groups: GROUPS }));
    fireEvent.click(toggle());
    expect(toggle()).toBeChecked();
    expect(screen.getByText(/ConflictOne/)).toBeInTheDocument();
    expect(screen.getByText(/ConflictTwo/)).toBeInTheDocument();
    expect(screen.queryByText(/GapOne/)).toBeNull();
    expect(screen.queryByText(/GapTwo/)).toBeNull();
  });

  it("AC-33 shows empty (toggle off) or emptyConflicts (toggle on) when there is nothing to show", () => {
    mount(base({ groups: [group("g3", "AgreeOne finding", "agreement", [take(A, "flagged"), take(B, "flagged")])] }));
    expect(screen.getByText(msg("runs.conflicts.empty"))).toBeInTheDocument();
    fireEvent.click(toggle());
    expect(screen.getByText(msg("runs.conflicts.emptyConflicts"))).toBeInTheDocument();
    expect(screen.queryByText(msg("runs.conflicts.empty"))).toBeNull();
  });

  it("AC-33 toggle on with only coverage gaps shows emptyConflicts", () => {
    mount(base({ groups: [GROUPS[0]!] }));
    fireEvent.click(toggle());
    expect(screen.getByText(msg("runs.conflicts.emptyConflicts"))).toBeInTheDocument();
  });

  it("AC-34 fewer than 2 done runs shows needTwo and no groups", () => {
    const failed = col("rB", "Bravo", "failed");
    mount(base({ columns: [A, failed], groups: [group("g2", "ConflictOne finding", "conflict", [take(A, "flagged"), take(failed, "failed")])] }));
    expect(screen.getByText(msg("runs.conflicts.needTwo"))).toBeInTheDocument();
    expect(screen.queryByText(/ConflictOne/)).toBeNull();
  });

  it("AC-93 shows the ungrouped count only when there are ungrouped findings", () => {
    const { unmount } = mount(base({ groups: GROUPS, ungrouped_finding_ids: ["x1", "x2", "x3"] }));
    expect(screen.getByText(msg("runs.conflicts.ungrouped", { count: 3 }))).toBeInTheDocument();
    unmount();
    mount(base({ groups: GROUPS, ungrouped_finding_ids: [] }));
    expect(screen.queryByText(/could not be grouped/)).toBeNull();
  });

  it("AC-94 a flagged take shows its representative severity and, via an expander, every original finding", () => {
    const f1 = finding({ id: "f1", title: "Original One", file: "src/a.ts", start_line: 10, end_line: 12, severity: "CRITICAL" });
    const f2 = finding({ id: "f2", title: "Original Two", file: "src/a.ts", start_line: 11, end_line: 15, severity: "WARNING" });
    const a = col("rA", "Alpha", "done", [f1, f2]);
    const b = col("rB", "Bravo", "done", []);
    const g = group("g2", "Group title", "conflict", [take(a, "flagged", { severity: "CRITICAL", finding_ids: ["f1", "f2"] }), take(b, "did_not_flag")]);
    mount(base({ columns: [a, b], groups: [g] }));
    expect(screen.getAllByText(new RegExp(msg("runs.severity.critical"), "i")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Original Two")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: msg("runs.conflicts.showFindings") }));
    expect(screen.getByText("Original One")).toBeInTheDocument();
    expect(screen.getByText("Original Two")).toBeInTheDocument();
    expect(screen.getByText(/src\/a\.ts:10-12/)).toBeInTheDocument();
    expect(screen.getByText(/src\/a\.ts:11-15/)).toBeInTheDocument();
  });

  it("AC-108 labels every take state and both conflict reasons", () => {
    const c = col("rC", "Charlie", "running"), d = col("rD", "Delta", "failed"), e = col("rE", "Echo", "cancelled");
    const g = group(
      "g2",
      "ConflictOne finding",
      "conflict",
      [take(A, "flagged"), take(B, "did_not_flag"), take(c, "pending"), take(d, "failed"), take(e, "cancelled")],
      { conflict_reasons: ["severity", "category"], pending: true },
    );
    mount(base({ columns: [A, B, c, d, e], groups: [g], agent_count: 5 }));
    for (const key of ["flagged", "didNotFlag", "pending", "failed", "cancelled"]) {
      expect(screen.getAllByText(new RegExp(msg(`runs.conflicts.${key}`), "i")).length).toBeGreaterThan(0);
    }
    expect(screen.getByText(new RegExp(msg("runs.conflicts.reason.severity"), "i"))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(msg("runs.conflicts.reason.category"), "i"))).toBeInTheDocument();
  });
});
