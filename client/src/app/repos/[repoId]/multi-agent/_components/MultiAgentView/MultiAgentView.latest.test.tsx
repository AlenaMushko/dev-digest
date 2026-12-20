import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import type { AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentColumn, FindingRecord, MultiAgentRun } from "@devdigest/shared";
import { ToastProvider } from "@/lib/toast";
import { formatUsd } from "@/lib/format";

const REPO = "11111111-1111-4111-8111-111111111111";
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { search: "", push: vi.fn(), replace: vi.fn() };
  const set = (url: string) => {
    state.search = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
    listeners.forEach((l) => l());
  };
  return { state, listeners, set };
});
vi.mock("next/navigation", async () => {
  const React = await import("react");
  return {
    useRouter: () => ({
      push: (u: string) => { nav.state.push(u); nav.set(u); },
      replace: (u: string) => { nav.state.replace(u); nav.set(u); },
    }),
    useParams: () => ({ repoId: "11111111-1111-4111-8111-111111111111" }),
    usePathname: () => "/repos/11111111-1111-4111-8111-111111111111/multi-agent",
    useSearchParams: () => {
      const s = React.useSyncExternalStore(
        (l) => { nav.listeners.add(l); return () => nav.listeners.delete(l); },
        () => nav.state.search,
        () => nav.state.search,
      );
      return React.useMemo(() => new URLSearchParams(s), [s]);
    },
  };
});
vi.mock("@/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer", () => ({
  default: ({ runId }: { runId: string }) => <div data-testid="trace-drawer">{runId}</div>,
  RunTraceDrawer: ({ runId }: { runId: string }) => <div data-testid="trace-drawer">{runId}</div>,
}));

import { MultiAgentView } from "./MultiAgentView";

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
  constructor(public url: string) { FakeEventSource.all.push(this); }
  addEventListener(k: string, fn: (e: MessageEvent) => void) { (this.listeners[k] ??= []).push(fn); }
  removeEventListener() {}
  close() { this.closed = true; }
  emit(ev: { runId: string; seq: number; kind: string; msg: string }) {
    const e = { data: JSON.stringify({ ...ev, t: "2026-12-01T10:00:00Z" }) } as MessageEvent;
    this.onmessage?.(e);
    for (const fn of this.listeners[ev.kind] ?? []) fn(e);
  }
}

type Req = { method: string; path: string };
type Out = { status?: number; body?: unknown } | Error;
const routes = new Map<string, (r: Req) => Out | Promise<Out>>();
const calls: Req[] = [];
const on = (key: string, h: ((r: Req) => Out | Promise<Out>) | object) =>
  routes.set(key, typeof h === "function" ? (h as (r: Req) => Out) : () => ({ body: h }));
const count = (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key).length;
const params = () => new URLSearchParams(nav.state.search);

beforeEach(() => {
  routes.clear();
  calls.length = 0;
  FakeEventSource.all = [];
  nav.state.push.mockReset();
  nav.state.replace.mockReset();
  nav.set("");
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const req = { method: init?.method ?? "GET", path: new URL(url).pathname };
      calls.push(req);
      const h = routes.get(`${req.method} ${req.path}`);
      const out = h ? await h(req) : { status: 404, body: { error: { code: "not_found", message: "no route" } } };
      if (out instanceof Error) throw out;
      const status = out.status ?? 200;
      return { ok: status < 400, status, statusText: String(status), json: async () => out.body } as Response;
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const finding = (o: Partial<FindingRecord>): FindingRecord => ({
  id: "f", severity: "WARNING", category: "bug", title: "T", file: "src/a.ts", start_line: 1, end_line: 2,
  rationale: "r", suggestion: null, confidence: 0.9, review_id: "rv", accepted_at: null, dismissed_at: null, ...o,
});
const col = (o: Partial<AgentColumn>): AgentColumn => ({
  run_id: "rA", agent_id: "a1", agent_name: "Alpha", provider: "openai", model: "m", status: "done", error: null, verdict: "comment",
  score: 80, summary: "Alpha summary", duration_ms: 12000, cost_usd: 0.02, findings: [], ...o,
});
const F1 = finding({ id: "F1", title: "Null deref in login", file: "src/a.ts", start_line: 5, end_line: 6 });
const F2 = finding({ id: "F2", title: "Null dereference login", file: "src/a.ts", start_line: 5, end_line: 6 });
const COLS = [col({ run_id: "rA", agent_name: "Alpha", findings: [F1] }), col({ run_id: "rB", agent_id: "a2", agent_name: "Bravo", findings: [F2] })];
const mk = (o: Partial<MultiAgentRun> = {}): MultiAgentRun => ({
  id: "mr1", pr_id: "pr1", pr_number: 12, ran_at: "2026-12-01T10:00:00Z", status: "done", completed_at: "2026-12-01T10:02:00Z",
  recovered_at: null, elapsed_ms: 120000, agent_count: 2, concurrency_limit: 4, global_concurrency_limit: 8, total_cost_usd: 0.04,
  cost_status: "complete", cost_known_count: 2, columns: COLS, groups: [], ungrouped_finding_ids: [], ...o,
});
const summary = (id: string, at: string) => ({ id, ran_at: at, status: "done", agent_count: 2, elapsed_ms: 1000, total_cost_usd: 0.01, cost_status: "complete" });
const pull = (id: string, number: number, title: string) => ({
  id, number, title, author: "u", branch: "b", base: "main", head_sha: "x", additions: 1, deletions: 1, files_count: 1, status: "open",
});

function guard<T extends { container: HTMLElement }>(r: T, min: number): T {
  // the component must have rendered something of its own (the toast host counts as 1)
  expect(r.container.children.length).toBeGreaterThan(min);
  return r;
}
function setup(o: { run?: MultiAgentRun; runs?: unknown[]; pulls?: unknown[] } = {}) {
  on(`GET /repos/${REPO}/pulls`, o.pulls ?? [pull("pr1", 12, "Fix login"), pull("pr2", 13, "Other")]);
  on("GET /pulls/pr1/multi-agent-runs", o.runs ?? [summary("mr1", "2026-12-01T10:00:00Z")]);
  on("GET /multi-agent-runs/mr1", o.run ?? mk());
}
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const node = (
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <ToastProvider>
          <MultiAgentView repoId={REPO} />
        </ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  return guard(render(node), 1);
}
const viewBtn = (k: "columns" | "tabs") => screen.getByRole("button", { name: new RegExp(`^${msg(`runs.page.view.${k}`)}$`, "i") });
const goUrl = (s: string) => nav.set(`?${s}`);
const nav0 = (s: string) => { nav.state.search = s; };


describe("MultiAgentView opens on the latest run", () => {
  const repoRun = (id: string, pr: string, at: string) => ({
    ...summary(id, at), pr_id: pr, pr_number: 12, pr_title: "Fix login",
  });

  it("no pr: replaces the URL with the newest run of the repo and shows it", async () => {
    setup();
    on(`GET /repos/${REPO}/multi-agent-runs`, [repoRun("mr1", "pr1", "2026-12-02T10:00:00Z")]);
    nav0("");
    mount();
    expect(await screen.findByText("Alpha")).toBeInTheDocument();
    expect(params().get("pr")).toBe("pr1");
    expect(params().get("run")).toBe("mr1");
  });

  it("no pr and no runs in the repo: keeps the empty state with Configure run", async () => {
    setup();
    on(`GET /repos/${REPO}/multi-agent-runs`, []);
    nav0("");
    mount();
    expect(await screen.findByText(msg("runs.page.noRun.bodySelect"))).toBeInTheDocument();
    expect(nav.state.replace).not.toHaveBeenCalled();
  });

  it("a finished run refreshes the run selector so it no longer says running", async () => {
    setup({ runs: [{ ...summary("mr1", "2026-12-01T10:00:00Z"), status: "running" }] });
    nav0("pr=pr1&run=mr1");
    mount();
    await screen.findByText("Alpha");
    on("GET /pulls/pr1/multi-agent-runs", [summary("mr1", "2026-12-01T10:00:00Z")]);
    await vi.waitFor(() => expect(count("GET /pulls/pr1/multi-agent-runs")).toBeGreaterThanOrEqual(2));
  });
});
