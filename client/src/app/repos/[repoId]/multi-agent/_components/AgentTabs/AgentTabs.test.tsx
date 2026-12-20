import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within, waitFor } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import type { AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentColumn, FindingRecord, MultiAgentRun } from "@devdigest/shared";
import { formatUsd } from "@/lib/format";
import { AgentTabs } from "./AgentTabs";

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

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async (url: string) => {
    const id = new URL(url).pathname.split("/")[2];
    return { ok: true, status: 200, statusText: "OK", json: async () => ({ finding: { id, accepted_at: "2026-12-01T10:00:00Z" } }) } as Response;
  });
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("EventSource", class { close() {} addEventListener() {} } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const finding = (o: Partial<FindingRecord>): FindingRecord => ({
  id: "f", severity: "WARNING", category: "bug", title: "T", file: "src/a.ts", start_line: 1, end_line: 2,
  rationale: "r", suggestion: null, confidence: 0.9, review_id: "rv", accepted_at: null, dismissed_at: null, ...o,
});
const F1 = finding({ id: "F1", severity: "CRITICAL", category: "security", title: "SQL injection", file: "src/db.ts", start_line: 40, end_line: 44, confidence: 0.98, rationale: "User input reaches the query", suggestion: "Use bound params" });
const F2 = finding({ id: "F2", title: "Rename variable", file: "src/x.ts", start_line: 7, end_line: 7, rationale: "Unclear name", suggestion: null });
const A: AgentColumn = { run_id: "rA", agent_id: "a1", agent_name: "Alpha", provider: "openai", model: "m", status: "done", error: null, verdict: "comment", score: 87, summary: "Alpha summary text", duration_ms: 12000, cost_usd: 0.0123, findings: [F1, F2] };
const B: AgentColumn = { ...A, run_id: "rB", agent_id: "a2", agent_name: "Bravo", score: 55, summary: "Bravo summary text", findings: [] };
const RUN: MultiAgentRun = {
  id: "mr1", pr_id: "pr1", pr_number: 1, ran_at: "2026-12-01T10:00:00Z", status: "done", completed_at: null, recovered_at: null,
  elapsed_ms: null, agent_count: 2, concurrency_limit: 4, global_concurrency_limit: 8, total_cost_usd: null, cost_status: "unknown",
  cost_known_count: 0, columns: [A, B], groups: [], ungrouped_finding_ids: [],
};
function mount(onViewTrace = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(["multi-agent-run", "mr1"], RUN);
  const r = render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <AgentTabs run={RUN} onViewTrace={onViewTrace} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  expect(r.container.firstChild).not.toBeNull();
  return onViewTrace;
}
const expand = (title: string) => fireEvent.click(screen.getByText(title));
const fetchPosts = () => fetchSpy.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

describe("AgentTabs", () => {
  it("AC-57 renders a tablist with one tab per run_id showing its score; arrow keys move the selection (NFR-6)", () => {
    mount();
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveTextContent("Alpha");
    expect(tabs[0]).toHaveTextContent("87");
    expect(tabs[1]).toHaveTextContent("Bravo");
    expect(tabs[1]).toHaveTextContent("55");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Bravo summary text")).toBeInTheDocument();
    fireEvent.keyDown(screen.getAllByRole("tab")[1]!, { key: "ArrowLeft" });
    expect(screen.getAllByRole("tab")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("AC-164 the active tab shows a summary card with score, summary, cost and View trace above the findings", () => {
    const onViewTrace = mount();
    expect(screen.getByText("Alpha summary text")).toBeInTheDocument();
    expect(screen.getByText(formatUsd(0.0123))).toBeInTheDocument();
    expect(screen.getAllByText("87").length).toBeGreaterThan(0);
    const summary = screen.getByText("Alpha summary text");
    const finding = screen.getByText("SQL injection");
    expect(summary.compareDocumentPosition(finding) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByText(msg("runs.viewTrace")));
    expect(onViewTrace).toHaveBeenCalledWith("rA");
  });

  it("AC-165 an expanded finding shows severity, category, range, whole-percent confidence, rationale, suggestion and actions", () => {
    mount();
    expand("SQL injection");
    expect(screen.getByText(/src\/db\.ts:40-44/)).toBeInTheDocument();
    expect(screen.getByText(/98%/)).toBeInTheDocument();
    expect(screen.getByText("User input reaches the query")).toBeInTheDocument();
    expect(screen.getByText("Use bound params")).toBeInTheDocument();
    expect(screen.getByText(/security/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: msg("runs.actions.accept") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: msg("runs.actions.dismiss") })).toBeInTheDocument();
  });

  it("AC-165 a finding without a suggestion shows no suggested fix", () => {
    mount();
    expand("Rename variable");
    expect(screen.getByText("Unclear name")).toBeInTheDocument();
    expect(screen.queryByText(msg("runs.trace.suggestedFix"))).toBeNull();
    expect(screen.queryByText("Use bound params")).toBeNull();
  });

  it("AC-58 Accept and Dismiss post to /findings/:id/accept|dismiss with the original id", async () => {
    mount();
    expand("SQL injection");
    fireEvent.click(screen.getByRole("button", { name: msg("runs.actions.accept") }));
    await waitFor(() => expect(fetchPosts()).toHaveLength(1));
    expect(new URL(fetchPosts()[0]![0] as string).pathname).toBe("/findings/F1/accept");
    expand("Rename variable");
    const dismiss = screen.getAllByRole("button", { name: msg("runs.actions.dismiss") });
    fireEvent.click(dismiss[dismiss.length - 1]!);
    await waitFor(() => expect(fetchPosts()).toHaveLength(2));
    expect(new URL(fetchPosts()[1]![0] as string).pathname).toBe("/findings/F2/dismiss");
  });

  it("AC-59 Learn and Eval are focusable aria-disabled buttons described by their coming-soon tooltips", () => {
    mount();
    expand("SQL injection");
    const learn = screen.getByRole("button", { name: new RegExp(`^${msg("runs.actions.learn")}`) });
    const evalBtn = screen.getByRole("button", { name: new RegExp(`^${msg("runs.actions.eval")}`) });
    for (const [btn, key] of [[learn, "learnSoon"], [evalBtn, "evalSoon"]] as const) {
      expect(btn).toHaveAttribute("aria-disabled", "true");
      expect(btn).not.toBeDisabled();
      btn.focus();
      expect(document.activeElement).toBe(btn);
      const id = btn.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      expect(document.getElementById(id!)).toHaveTextContent(msg(`runs.actions.${key}`));
    }
  });

  it("AC-168 activating Learn or Eval sends no request", () => {
    mount();
    expand("SQL injection");
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${msg("runs.actions.learn")}`) }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${msg("runs.actions.eval")}`) }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("AC-60 there is no Reply to author button", () => {
    mount();
    expand("SQL injection");
    expect(screen.getByRole("button", { name: msg("runs.actions.accept") })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reply/i })).toBeNull();
  });
});
