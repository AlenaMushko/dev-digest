import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import type { AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ToastProvider } from "@/lib/toast";
import { formatUsd } from "@/lib/format";

const REPO = "11111111-1111-4111-8111-111111111111";
const nav = vi.hoisted(() => ({ search: "", push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useParams: () => ({ repoId: "11111111-1111-4111-8111-111111111111" }),
  usePathname: () => "/repos/x/multi-agent/new",
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { ConfigureRunView } from "./ConfigureRunView";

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
const runLabel = (n: number) => new RegExp(`Run multi-agent review \\(${n}\\)`);

type Req = { method: string; path: string; body: any; headers: Record<string, string> };
type Out = { status?: number; body?: unknown } | Error;
const routes = new Map<string, (r: Req) => Out | Promise<Out>>();
const calls: Req[] = [];
const on = (key: string, h: ((r: Req) => Out | Promise<Out>) | object) =>
  routes.set(key, typeof h === "function" ? (h as (r: Req) => Out) : () => ({ body: h }));
const posts = () => calls.filter((c) => c.method === "POST");
const count = (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key).length;

beforeEach(() => {
  routes.clear();
  calls.length = 0;
  nav.search = "";
  nav.push.mockReset();
  nav.replace.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const req: Req = {
        method: init?.method ?? "GET",
        path: u.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        headers: Object.fromEntries(
          Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
        ),
      };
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
  vi.unstubAllGlobals();
});

const agent = (id: string, name: string, enabled = true) => ({
  id, name, description: `${name} does reviews`, provider: "openai", model: "gpt-4.1", system_prompt: "p",
  enabled, version: 1, strategy: "single-pass", ci_fail_on: "critical", repo_intel: true, skill_count: 0,
});
const estimate = (id: string, dur: number | null, cost: number | null) => ({
  agent_id: id, provider: "openai", model: "gpt-4.1",
  duration_sample_size: dur == null ? 0 : 5, avg_duration_ms: dur,
  cost_sample_size: cost == null ? 0 : 5, avg_cost_usd: cost,
});
const pr = (id: string, number: number, title: string) => ({
  id, number, title, author: "u", branch: "b", base: "main", head_sha: "abc", additions: 1, deletions: 1, files_count: 1, status: "open",
});
const PULLS = [pr("pr1", 12, "Fix login"), pr("pr2", 13, "Add cache")];
const AGENTS = [agent("a1", "Security"), agent("a2", "Style"), agent("a3", "Legacy", false)];
const estimates = (agents: unknown[], l = 4, g = 8) => ({ concurrency_limit: l, global_concurrency_limit: g, window: 10, agents });

function guard<T extends { container: HTMLElement }>(r: T, min: number): T {
  // the component must have rendered something of its own (the toast host counts as 1)
  expect(r.container.children.length).toBeGreaterThan(min);
  return r;
}
function setup(o: { agents?: unknown[]; est?: unknown } = {}) {
  on("GET /repos/" + REPO + "/pulls", PULLS);
  on("GET /agents", o.agents ?? AGENTS);
  on("GET /agents/run-estimates", o.est ?? estimates([estimate("a1", 45000, 0.05), estimate("a2", 30000, 0.02), estimate("a3", null, null)]));
  on("POST /pulls/pr1/multi-agent-run", { id: "mr1", pr_id: "pr1", status: "running" });
}
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return guard(render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <ToastProvider>
          <ConfigureRunView repoId={REPO} />
        </ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  ), 1);
}
const box = (name: RegExp | string) => screen.getByRole("checkbox", { name });
const runBtn = (n: number) => screen.getByRole("button", { name: runLabel(n) }) as HTMLButtonElement;
const anyRunBtn = () => screen.getByRole("button", { name: /Run multi-agent review/ }) as HTMLButtonElement;
const card = (name: string) => box(new RegExp(name)).closest("label") as HTMLElement;
const waitAgents = () => vi.waitFor(() => expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0));
const prSelect = () => screen.getByRole("combobox") as HTMLSelectElement;

describe("ConfigureRunView PR select", () => {
  it("AC-45 fills the PR select from the repo pulls and preselects the pr param", async () => {
    setup();
    nav.search = "pr=pr1";
    mount();
    await vi.waitFor(() => expect(within(prSelect()).getAllByRole("option").length).toBeGreaterThanOrEqual(2));
    expect(within(prSelect()).getByText(msg("runs.page.prItem", { number: 12, title: "Fix login" }))).toBeInTheDocument();
    expect(within(prSelect()).getByText(msg("runs.page.prItem", { number: 13, title: "Add cache" }))).toBeInTheDocument();
    await vi.waitFor(() => expect(prSelect().value).toBe("pr1"));
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(anyRunBtn());
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.path).toBe("/pulls/pr1/multi-agent-run");
  });

  it("AC-45 AC-46 AC-151 a pr param of another repo is ignored: empty state and disabled button", async () => {
    setup();
    nav.search = "pr=foreign-pr";
    mount();
    await vi.waitFor(() => expect(within(prSelect()).getAllByRole("option").length).toBeGreaterThanOrEqual(2));
    expect(prSelect().value).not.toBe("foreign-pr");
    expect(screen.getByText(msg("runs.page.pickPrFirst"))).toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(anyRunBtn().disabled).toBe(true);
  });

  it("AC-46 AC-151 with no PR selected the agents area is the empty state and the button is disabled", async () => {
    setup();
    mount();
    await vi.waitFor(() => expect(within(prSelect()).getAllByRole("option").length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText(msg("runs.page.pickPrFirst"))).toBeInTheDocument();
    expect(anyRunBtn().disabled).toBe(true);
  });
});

describe("ConfigureRunView agents and estimates", () => {
  it("AC-47 AC-26 AC-136 lists each agent as a card with description, ≈ estimate and Select all", async () => {
    setup();
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    await vi.waitFor(() => expect(within(card("Security")).getByText(/≈/)).toBeInTheDocument());
    expect(within(card("Security")).getByText(/Security does reviews/)).toBeInTheDocument();
    expect(within(card("Legacy")).getByText(msg("runs.estimate.noData"))).toBeInTheDocument();
    expect(document.querySelector(`[title="${msg("runs.estimate.scope")}"]`)).not.toBeNull();
    fireEvent.click(screen.getByText(msg("runs.page.selectAll")));
    for (const c of screen.getAllByRole("checkbox")) expect(c).toBeChecked();
    expect(runBtn(3)).toBeInTheDocument();
  });

  it("AC-48 AC-152 the button shows N and is disabled for 0 and for more than 8", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => agent(`n${i}`, `Agent${i}`));
    setup({ agents: nine, est: estimates([]) });
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    expect(runBtn(0).disabled).toBe(true);
    fireEvent.click(box(/Agent0/));
    expect(runBtn(1).disabled).toBe(false);
    fireEvent.click(screen.getByText(msg("runs.page.selectAll")));
    expect(runBtn(9).disabled).toBe(true);
    fireEvent.click(box(/Agent8/));
    expect(runBtn(8).disabled).toBe(false);
  });

  it("AC-25 a partial cost shows the known subtotal followed by costPartial", async () => {
    setup({ est: estimates([estimate("a1", 45000, 0.05), estimate("a2", 30000, null), estimate("a3", null, null)]) });
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Style/));
    await vi.waitFor(() => expect(screen.getByText(msg("runs.estimate.costPartial", { known: 1, total: 2 }), { exact: false })).toBeInTheDocument());
    expect(screen.getAllByText(new RegExp(`≈\\s*${formatUsd(0.05).replace("$", "\\$")}`)).length).toBeGreaterThan(0);
  });

  it("AC-134 an unknown duration with a known cost shows durationUnknown instead of a number", async () => {
    setup({ est: estimates([estimate("a1", 45000, 0.05), estimate("a2", null, 0.02), estimate("a3", null, null)]) });
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Style/));
    expect(await screen.findByText(msg("runs.estimate.durationUnknown"))).toBeInTheDocument();
  });

  it("AC-135 when cost and duration are both unknown the totals show noData", async () => {
    setup({ est: estimates([estimate("a1", null, null), estimate("a2", null, null), estimate("a3", null, null)]) });
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Style/));
    // one noData per agent card (3) plus one for the totals
    await vi.waitFor(() => expect(screen.getAllByText(msg("runs.estimate.noData"))).toHaveLength(4));
  });

  it("AC-100 AC-48 shows the mode text: parallel, single agent, sequential", async () => {
    setup();
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    await vi.waitFor(() => expect(screen.getByText(msg("runs.page.singleAgent"))).toBeInTheDocument());
    fireEvent.click(box(/Style/));
    await vi.waitFor(() => expect(screen.getByText(msg("runs.page.parallel", { limit: 4 }))).toBeInTheDocument());
    cleanup();
    setup({ est: estimates([], 1, 8) });
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Style/));
    await vi.waitFor(() => expect(screen.getByText(msg("runs.page.sequential"))).toBeInTheDocument());
  });

  it("AC-49 with no agents shows noAgents with a CTA to /agents", async () => {
    setup({ agents: [] });
    nav.search = "pr=pr1";
    mount();
    expect(await screen.findByText(msg("runs.page.noAgents.title"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: msg("runs.page.noAgents.cta") }));
    expect(nav.push).toHaveBeenCalledWith("/agents");
  });

  it("AC-101 while estimates load there is a loading state, never a zero-filled or noData estimate", async () => {
    setup();
    on("GET /agents/run-estimates", () => new Promise<Out>(() => {}));
    nav.search = "pr=pr1";
    const { container } = mount();
    await waitAgents();
    expect(container.textContent?.trim().length).toBeGreaterThan(0);
    expect(screen.queryByText(msg("runs.errors.loadFailed"))).toBeNull();
    expect(screen.queryByText(msg("runs.estimate.noData"))).toBeNull();
    expect(container.textContent).not.toContain("$0.00");
  });

  it("AC-153 a failed estimates request shows loadFailed with a Retry that repeats it", async () => {
    setup();
    on("GET /agents/run-estimates", () => ({ status: 500, body: { error: { code: "x", message: "boom" } } }));
    nav.search = "pr=pr1";
    mount();
    expect(await screen.findByText(msg("runs.errors.loadFailed"))).toBeInTheDocument();
    const before = count("GET /agents/run-estimates");
    fireEvent.click(screen.getByRole("button", { name: msg("runs.errors.retry") }));
    await vi.waitFor(() => expect(count("GET /agents/run-estimates")).toBe(before + 1));
  });

  it("AC-154 with failing estimates and a PR with 2 agents the run button stays enabled", async () => {
    setup();
    on("GET /agents/run-estimates", () => ({ status: 500, body: { error: { code: "x", message: "boom" } } }));
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Style/));
    await vi.waitFor(() => expect(count("GET /agents/run-estimates")).toBe(1));
    expect(runBtn(2).disabled).toBe(false);
  });
});

describe("ConfigureRunView launch", () => {
  it("AC-50 AC-148 a launch posts the checked ids (disabled included) and navigates to the results", async () => {
    setup();
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(box(/Legacy/));
    fireEvent.click(runBtn(2));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ agent_ids: ["a1", "a3"] });
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/repos/${REPO}/multi-agent?pr=pr1&run=mr1`));
  });

  it("AC-96 a pending launch keeps the button disabled and sends no second request", async () => {
    setup();
    let release!: () => void;
    on("POST /pulls/pr1/multi-agent-run", () => new Promise<Out>((res) => (release = () => res({ body: { id: "mr1" } }))));
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    const btn = runBtn(1);
    fireEvent.click(btn);
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(posts()).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalled());
  });

  it("AC-43 a 409 shows the in-progress toast and navigates to the running run", async () => {
    setup();
    on("POST /pulls/pr1/multi-agent-run", () => ({
      status: 409,
      body: { error: { code: "multi_agent_run_in_progress", message: "busy", details: { multi_agent_run_id: "mr9" } } },
    }));
    nav.search = "pr=pr1";
    mount();
    await waitAgents();
    fireEvent.click(box(/Security/));
    fireEvent.click(runBtn(1));
    expect(await screen.findByText(msg("runs.errors.inProgress"))).toBeInTheDocument();
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/repos/${REPO}/multi-agent?pr=pr1&run=mr9`));
  });
});
