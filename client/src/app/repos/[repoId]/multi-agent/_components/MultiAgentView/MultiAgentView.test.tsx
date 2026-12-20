import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within, waitFor, act } from "@testing-library/react";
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

describe("MultiAgentView URL states", () => {
  it("AC-51 pr + run shows that run", async () => {
    setup();
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(count("GET /multi-agent-runs/mr1")).toBeGreaterThanOrEqual(1);
  });

  it("AC-155 only pr shows the newest run of that PR", async () => {
    setup({ runs: [summary("mr2", "2026-12-02T10:00:00Z"), summary("mr1", "2026-12-01T10:00:00Z")] });
    on("GET /multi-agent-runs/mr2", mk({ id: "mr2", columns: [col({ run_id: "rZ", agent_name: "Zulu" })], agent_count: 1 }));
    nav0("pr=pr1");
    mount();
    expect(await screen.findByText("Zulu")).toBeInTheDocument();
    expect(count("GET /multi-agent-runs/mr1")).toBe(0);
  });

  it("AC-156 a PR without runs shows noRun with a CTA to Configure run", async () => {
    setup({ runs: [] });
    nav0("pr=pr1");
    mount();
    expect(await screen.findByText(msg("runs.page.noRun.title"))).toBeInTheDocument();
    const cta = screen.getByRole("button", { name: new RegExp(`${msg("runs.page.noRun.cta")}|${msg("runs.page.configure")}`) });
    fireEvent.click(cta);
    expect(nav.state.push).toHaveBeenCalledWith(expect.stringContaining(`/repos/${REPO}/multi-agent/new`));
  });

  it("AC-157 no pr shows bodySelect with a CTA to Configure run", async () => {
    setup();
    nav0("");
    mount();
    expect(await screen.findByText(msg("runs.page.noRun.bodySelect"))).toBeInTheDocument();
    const cta = screen.getByRole("button", { name: new RegExp(`${msg("runs.page.noRun.cta")}|${msg("runs.page.configure")}`) });
    fireEvent.click(cta);
    expect(nav.state.push).toHaveBeenCalledWith(expect.stringContaining(`/repos/${REPO}/multi-agent/new`));
  });

  it("AC-99 a run of another PR shows notFound and none of its data", async () => {
    setup({ run: mk({ pr_id: "pr-other" }) });
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.page.notFound"))).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText("Null deref in login")).toBeNull();
  });

  it("AC-99 a pr that is not in this repo shows notFound", async () => {
    setup();
    nav0("pr=foreign&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.page.notFound"))).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("AC-101 while the run loads there is a loading state, not an error or empty state", async () => {
    setup();
    on("GET /multi-agent-runs/mr1", () => new Promise<Out>(() => {}));
    nav0("pr=pr1&run=mr1");
    const { container } = mount();
    await waitFor(() => expect(count("GET /multi-agent-runs/mr1")).toBe(1));
    expect(container.textContent?.trim().length).toBeGreaterThan(0);
    for (const k of ["runs.errors.loadFailed", "runs.page.notFound", "runs.page.noRun.title"]) {
      expect(screen.queryByText(msg(k))).toBeNull();
    }
  });

  it("AC-153 a failed run request shows loadFailed with a Retry that repeats it", async () => {
    setup();
    on("GET /multi-agent-runs/mr1", () => ({ status: 500, body: { error: { code: "x", message: "boom" } } }));
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.errors.loadFailed"))).toBeInTheDocument();
    const before = count("GET /multi-agent-runs/mr1");
    fireEvent.click(screen.getByRole("button", { name: msg("runs.errors.retry") }));
    await waitFor(() => expect(count("GET /multi-agent-runs/mr1")).toBe(before + 1));
  });

  it("AC-153 a failed run-history request shows loadFailed with a Retry that repeats it", async () => {
    setup();
    on("GET /pulls/pr1/multi-agent-runs", () => ({ status: 500, body: { error: { code: "x", message: "boom" } } }));
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.errors.loadFailed"))).toBeInTheDocument();
    const before = count("GET /pulls/pr1/multi-agent-runs");
    fireEvent.click(screen.getByRole("button", { name: msg("runs.errors.retry") }));
    await waitFor(() => expect(count("GET /pulls/pr1/multi-agent-runs")).toBe(before + 1));
  });
});

describe("MultiAgentView header", () => {
  it("AC-52 AC-100 AC-137 AC-158 shows PR, agent count, mode, a complete cost without ≈ and the cost scope tooltip", async () => {
    setup();
    nav0("pr=pr1&run=mr1");
    const { container } = mount();
    expect(await screen.findByText(/Fix login/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /#12/ })).toBeInTheDocument();
    expect(screen.getByText(msg("runs.page.agentsCount", { count: 2 }), { exact: false })).toBeInTheDocument();
    expect(screen.getByText(msg("runs.page.parallel", { limit: 4 }), { exact: false })).toBeInTheDocument();
    expect(screen.getByText(msg("runs.page.costTotal", { cost: formatUsd(0.04) }), { exact: false })).toBeInTheDocument();
    expect(document.querySelector(`[title="${msg("runs.page.costScope")}"]`)).not.toBeNull();
    expect(screen.queryByText(msg("runs.page.running"))).toBeNull();
    expect(container.textContent).not.toContain("≈");
    fireEvent.click(screen.getByRole("button", { name: msg("runs.page.configure") }));
    expect(nav.state.push).toHaveBeenCalledWith(expect.stringContaining(`/repos/${REPO}/multi-agent/new`));
  });

  it("AC-52 AC-100 a running run shows the running text, a partial cost and the single-agent / sequential modes", async () => {
    setup({ run: mk({ status: "running", completed_at: null, elapsed_ms: null, cost_status: "partial", cost_known_count: 1, total_cost_usd: 0.02, agent_count: 3 }) });
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.page.running"))).toBeInTheDocument();
    expect(screen.getByText(msg("runs.page.costPartial", { cost: formatUsd(0.02), known: 1, total: 3 }), { exact: false })).toBeInTheDocument();
    cleanup();
    setup({ run: mk({ agent_count: 1, columns: [COLS[0]!] }) });
    mount();
    expect(await screen.findByText(msg("runs.page.singleAgent"), { exact: false })).toBeInTheDocument();
    cleanup();
    setup({ run: mk({ concurrency_limit: 1 }) });
    mount();
    expect(await screen.findByText(msg("runs.page.sequential"), { exact: false })).toBeInTheDocument();
  });

  it("AC-52 recovered and unknown-cost runs show recovered and costUnknown", async () => {
    setup({ run: mk({ recovered_at: "2026-12-01T11:00:00Z", completed_at: null, elapsed_ms: null, cost_status: "unknown", total_cost_usd: null, cost_known_count: 0 }) });
    nav0("pr=pr1&run=mr1");
    mount();
    expect(await screen.findByText(msg("runs.page.recovered"), { exact: false })).toBeInTheDocument();
    expect(screen.getByText(msg("runs.page.costUnknown"))).toBeInTheDocument();
  });
});

describe("MultiAgentView run selector, view toggle and trace", () => {
  it("AC-53 AC-159 the selector lists the PR's runs and choosing one sets the run parameter", async () => {
    setup({ runs: [summary("mr2", "2026-12-02T10:00:00Z"), summary("mr1", "2026-12-01T10:00:00Z")] });
    on("GET /multi-agent-runs/mr2", mk({ id: "mr2", columns: [col({ run_id: "rZ", agent_name: "Zulu" })], agent_count: 1 }));
    nav0("pr=pr1&run=mr1");
    mount();
    await screen.findByText("Alpha");
    const select = screen.getByRole("combobox", { name: msg("runs.page.runSelector") }) as HTMLSelectElement;
    expect(within(select).getAllByRole("option")).toHaveLength(2);
    fireEvent.change(select, { target: { value: "mr2" } });
    expect(params().get("run")).toBe("mr2");
    expect(await screen.findByText("Zulu")).toBeInTheDocument();
  });

  it("AC-54 AC-160 AC-161 toggle: columns by default (also for an invalid view), view param stored, no new request", async () => {
    setup();
    nav0("pr=pr1&run=mr1&view=bogus");
    mount();
    await screen.findByText("Alpha");
    expect(viewBtn("columns")).toHaveAttribute("aria-pressed", "true");
    expect(viewBtn("tabs")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("tablist")).toBeNull();
    const before = calls.length;
    fireEvent.click(viewBtn("tabs"));
    expect(params().get("view")).toBe("tabs");
    expect(await screen.findByRole("tablist")).toBeInTheDocument();
    expect(viewBtn("tabs")).toHaveAttribute("aria-pressed", "true");
    expect(viewBtn("columns")).toHaveAttribute("aria-pressed", "false");
    expect(calls.length).toBe(before);
  });

  it("AC-61 View trace opens the trace drawer for that column's run_id", async () => {
    setup();
    nav0("pr=pr1&run=mr1");
    mount();
    await screen.findByText("Alpha");
    fireEvent.click(screen.getAllByText(msg("runs.viewTrace"))[1]!);
    expect(await screen.findByTestId("trace-drawer")).toHaveTextContent("rB");
  });
});

const until = (fn: () => void) =>
  act(async () => {
    await vi.waitFor(fn);
  });

describe("MultiAgentView live updates", () => {
  it("AC-65 a column flipping to done shows its findings, score and cost without a reload", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const running = mk({
      status: "running", completed_at: null, elapsed_ms: null, cost_status: "unknown", total_cost_usd: null, cost_known_count: 0,
      columns: [col({ run_id: "rA", status: "running", score: null, cost_usd: null, duration_ms: null, findings: [] })], agent_count: 1,
    });
    const done = mk({
      columns: [col({ run_id: "rA", status: "done", score: 91, cost_usd: 0.0321, findings: [F1] })], agent_count: 1,
    });
    let n = 0;
    setup();
    on("GET /multi-agent-runs/mr1", () => ({ body: n++ === 0 ? running : done }));
    nav0("pr=pr1&run=mr1");
    mount();
    await until(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
    expect(screen.queryByText("Null deref in login")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });
    await until(() => expect(screen.getByText("Null deref in login")).toBeInTheDocument());
    expect(screen.getByText("91")).toBeInTheDocument();
    expect(screen.getAllByText(formatUsd(0.0321)).length).toBeGreaterThan(0);
  });

  it("AC-64 after a reload the statuses come from the server and the live line is rebuilt from the replay without duplicates", async () => {
    const running = mk({
      status: "running", completed_at: null, elapsed_ms: null,
      columns: [col({ run_id: "rA", status: "running", score: null, cost_usd: null, findings: [] })], agent_count: 1,
    });
    setup({ run: running });
    nav0("pr=pr1&run=mr1");
    const first = mount();
    await screen.findByText("Alpha");
    await waitFor(() => expect(FakeEventSource.all.length).toBeGreaterThan(0));
    act(() => {
      FakeEventSource.all[0]!.emit({ runId: "rA", seq: 1, kind: "info", msg: "stale before reload" });
    });
    first.unmount();

    FakeEventSource.all = [];
    mount();
    await screen.findByText("Alpha");
    expect(screen.getByText(/^running$/i)).toBeInTheDocument();
    await waitFor(() => expect(FakeEventSource.all.length).toBeGreaterThan(0));
    const es = FakeEventSource.all[FakeEventSource.all.length - 1]!;
    expect(screen.queryByText("stale before reload")).toBeNull();
    act(() => {
      es.emit({ runId: "rA", seq: 1, kind: "info", msg: "replayed line" });
      es.emit({ runId: "rA", seq: 1, kind: "info", msg: "replayed line" });
    });
    await waitFor(() => expect(screen.getAllByText("replayed line")).toHaveLength(1));
  });
});

describe("MultiAgentView finding actions", () => {
  const accepted = () => screen.queryAllByText(/accepted/i);

  async function acceptF1InTabs(serverState: { value: MultiAgentRun }) {
    on("POST /findings/F1/accept", () => {
      serverState.value = mk({ columns: [col({ run_id: "rA", findings: [{ ...F1, accepted_at: "2026-12-01T12:00:00Z" }] }), COLS[1]!] });
      return { body: { finding: { ...F1, accepted_at: "2026-12-01T12:00:00Z" } } };
    });
    nav0("pr=pr1&run=mr1&view=tabs");
    mount();
    fireEvent.click(await screen.findByText("Null deref in login"));
    fireEvent.click(screen.getByRole("button", { name: msg("runs.actions.accept") }));
  }

  it("AC-58 AC-104 AC-166 accepting in Tabs shows the state there and in Columns, leaving the sibling finding unchanged", async () => {
    const state = { value: mk() };
    setup();
    on("GET /multi-agent-runs/mr1", () => ({ body: state.value }));
    await acceptF1InTabs(state);
    await waitFor(() => expect(count("POST /findings/F1/accept")).toBe(1));
    await waitFor(() => expect(accepted().length).toBeGreaterThan(0));
    fireEvent.click(viewBtn("columns"));
    await waitFor(() => expect(screen.getByText("Null dereference login")).toBeInTheDocument());
    expect(accepted()).toHaveLength(1);
    expect(count("POST /findings/F2/accept")).toBe(0);
  });

  it("AC-167 after a reload the persisted accepted state is shown", async () => {
    const accept = { ...F1, accepted_at: "2026-12-01T12:00:00Z" };
    setup({ run: mk({ columns: [col({ run_id: "rA", findings: [accept] }), COLS[1]!] }) });
    nav0("pr=pr1&run=mr1&view=columns");
    mount();
    await screen.findByText("Null deref in login");
    expect(accepted()).toHaveLength(1);
  });
});
