import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import type { AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentColumn, FindingRecord, MultiAgentRun } from "@devdigest/shared";
import { formatUsd, NO_VALUE } from "@/lib/format";
import { AgentColumns } from "./AgentColumns";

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

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  listeners: Record<string, ((e: MessageEvent) => void)[]> = {};
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(k: string, fn: (e: MessageEvent) => void) {
    (this.listeners[k] ??= []).push(fn);
  }
  removeEventListener() {}
  close() {
    this.closed = true;
  }
  emit(ev: { runId: string; seq: number; kind: string; msg: string }) {
    const e = { data: JSON.stringify({ ...ev, t: "2026-12-01T10:00:00Z" }) } as MessageEvent;
    this.onmessage?.(e);
    for (const fn of this.listeners[ev.kind] ?? []) fn(e);
  }
}
const sourceFor = (runId: string) => FakeEventSource.all.filter((s) => s.url.endsWith(`/runs/${runId}/events`));

beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const finding = (o: Partial<FindingRecord>): FindingRecord => ({
  id: "f", severity: "WARNING", category: "bug", title: "T", file: "src/a.ts", start_line: 1, end_line: 2,
  rationale: "r", suggestion: null, confidence: 0.9, review_id: "rv", accepted_at: null, dismissed_at: null, ...o,
});
const col = (o: Partial<AgentColumn>): AgentColumn => ({
  run_id: "r1", agent_id: "a1", agent_name: "Security", provider: "openai", model: "gpt-4.1", status: "done", error: null,
  verdict: "comment", score: 87, summary: "ok", duration_ms: 12000, cost_usd: 0.0123, findings: [], ...o,
});
const runOf = (columns: AgentColumn[]): MultiAgentRun => ({
  id: "mr1", pr_id: "pr1", pr_number: 1, ran_at: "2026-12-01T10:00:00Z", status: "running", completed_at: null, recovered_at: null,
  elapsed_ms: null, agent_count: columns.length, concurrency_limit: 4, global_concurrency_limit: 8, total_cost_usd: null,
  cost_status: "unknown", cost_known_count: 0, columns, groups: [], ungrouped_finding_ids: [],
});
function ui(columns: AgentColumn[], onViewTrace = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const node = (cols: AgentColumn[]) => (
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <AgentColumns run={runOf(cols)} onViewTrace={onViewTrace} />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const r = render(node(columns));
  expect(r.container.firstChild).not.toBeNull();
  return { ...r, rerunWith: (cols: AgentColumn[]) => r.rerender(node(cols)), onViewTrace };
}

describe("AgentColumns", () => {
  it("AC-55 AC-87 renders one column per run_id, labelling a deleted agent", () => {
    ui([col({ run_id: "r1", agent_id: null, agent_name: null }), col({ run_id: "r2", agent_id: null, agent_name: null })]);
    expect(screen.getAllByText(msg("runs.viewTrace"))).toHaveLength(2);
    expect(screen.getAllByText(msg("runs.column.deletedAgent"))).toHaveLength(2);
  });

  it("AC-162 header shows label, status badge, cost via formatUsd and the score; unknown cost and score are —", () => {
    ui([
      col({ run_id: "r1", agent_name: "Security", status: "done", cost_usd: 0.0123, score: 87 }),
      col({ run_id: "r2", agent_name: "Style", status: "queued", cost_usd: null, score: null, duration_ms: null }),
    ]);
    expect(screen.getByText("Security")).toBeInTheDocument();
    expect(screen.getByText("Style")).toBeInTheDocument();
    expect(screen.getByText(/^done$/i)).toBeInTheDocument();
    expect(screen.getByText(/^queued$/i)).toBeInTheDocument();
    expect(screen.getByText(formatUsd(0.0123))).toBeInTheDocument();
    expect(screen.getByText("87")).toBeInTheDocument();
    expect(screen.getAllByText(NO_VALUE).length).toBeGreaterThan(0);
  });

  it("AC-163 lists findings (severity, title, file:line) above a footer with View trace and the count", () => {
    const { onViewTrace } = ui([
      col({
        run_id: "r1",
        findings: [
          finding({ id: "f1", severity: "CRITICAL", title: "SQL injection", file: "src/db.ts", start_line: 42 }),
          finding({ id: "f2", severity: "SUGGESTION", title: "Rename var", file: "src/x.ts", start_line: 7 }),
        ],
      }),
    ]);
    expect(screen.getByText("SQL injection")).toBeInTheDocument();
    expect(screen.getByText("Rename var")).toBeInTheDocument();
    expect(screen.getByText(/src\/db\.ts:42/)).toBeInTheDocument();
    expect(screen.getByText(/src\/x\.ts:7/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(msg("runs.severity.critical"), "i"))).toBeInTheDocument();
    expect(screen.getByText(msg("runs.column.findingsCount", { count: 2 }))).toBeInTheDocument();
    fireEvent.click(screen.getByText(msg("runs.viewTrace")));
    expect(onViewTrace).toHaveBeenCalledWith("r1");
  });

  it("AC-56 a failed run shows its error, View trace and no score; a null error shows failedNoReason; cancelled likewise", () => {
    const { onViewTrace } = ui([
      col({ run_id: "r1", agent_name: "A", status: "failed", error: "Provider said [REDACTED]", score: 71 }),
      col({ run_id: "r2", agent_name: "B", status: "failed", error: null, score: 72 }),
      col({ run_id: "r3", agent_name: "C", status: "cancelled", error: "Cancelled by user", score: 73 }),
    ]);
    expect(screen.getByText("Provider said [REDACTED]")).toBeInTheDocument();
    expect(screen.getByText(msg("runs.column.failedNoReason"))).toBeInTheDocument();
    expect(screen.getByText("Cancelled by user")).toBeInTheDocument();
    for (const s of ["71", "72", "73"]) expect(screen.queryByText(s)).toBeNull();
    const traces = screen.getAllByText(msg("runs.viewTrace"));
    expect(traces).toHaveLength(3);
    fireEvent.click(traces[1]!);
    expect(onViewTrace).toHaveBeenCalledWith("r2");
  });

  it("AC-63 queued and running columns subscribe to their run events and show the latest msg; done ones do not", () => {
    ui([
      col({ run_id: "rq", agent_name: "Q", status: "queued" }),
      col({ run_id: "rr", agent_name: "R", status: "running" }),
      col({ run_id: "rd", agent_name: "D", status: "done" }),
    ]);
    expect(sourceFor("rq")).toHaveLength(1);
    expect(sourceFor("rr")).toHaveLength(1);
    expect(sourceFor("rd")).toHaveLength(0);
    act(() => {
      sourceFor("rr")[0]!.emit({ runId: "rr", seq: 1, kind: "info", msg: "Reading diff" });
      sourceFor("rr")[0]!.emit({ runId: "rr", seq: 2, kind: "tool", msg: "Calling tool grep" });
    });
    return waitFor(() => {
      expect(screen.getByText("Calling tool grep")).toBeInTheDocument();
      expect(screen.queryByText("Reading diff")).toBeNull();
    });
  });

  it("AC-103 closes a column's connection when it leaves running", async () => {
    const { rerunWith } = ui([col({ run_id: "rr", status: "running" })]);
    const es = sourceFor("rr")[0]!;
    expect(es).toBeDefined();
    expect(es.closed).toBe(false);
    rerunWith([col({ run_id: "rr", status: "done" })]);
    await waitFor(() => expect(es.closed).toBe(true));
  });

  it("AC-103 closes the connection when the page unmounts", () => {
    const { unmount } = ui([col({ run_id: "rr", status: "queued" })]);
    const es = sourceFor("rr")[0]!;
    expect(es).toBeDefined();
    expect(es.closed).toBe(false);
    unmount();
    expect(es.closed).toBe(true);
  });
});
