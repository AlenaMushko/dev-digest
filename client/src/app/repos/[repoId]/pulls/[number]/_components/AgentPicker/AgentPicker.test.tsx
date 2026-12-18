import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AbstractIntlMessages } from "next-intl";
import { ToastProvider } from "@/lib/toast";

const REPO = "11111111-1111-4111-8111-111111111111";
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useParams: () => ({ repoId: "11111111-1111-4111-8111-111111111111", number: "12" }),
  usePathname: () => "/repos/x/pulls/12",
  useSearchParams: () => new URLSearchParams(),
}));

import { AgentPicker } from "./AgentPicker";

// ---- messages (real files, so wording follows the i18n keys) ----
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

// ---- fetch router ----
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
  nav.push.mockReset();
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
  id, name, description: `${name} desc`, provider: "openai", model: "gpt-4.1", system_prompt: "p",
  enabled, version: 1, strategy: "single-pass", ci_fail_on: "critical", repo_intel: true, skill_count: 0,
});
const estimate = (id: string, dur: number | null, cost: number | null) => ({
  agent_id: id, provider: "openai", model: "gpt-4.1",
  duration_sample_size: dur == null ? 0 : 5, avg_duration_ms: dur,
  cost_sample_size: cost == null ? 0 : 5, avg_cost_usd: cost,
});
const AGENTS = [agent("a1", "Security"), agent("a2", "Style"), agent("a3", "Legacy", false)];
const EST = { concurrency_limit: 4, global_concurrency_limit: 8, window: 10, agents: [estimate("a1", 45000, 0.05), estimate("a2", null, null), estimate("a3", 30000, 0.01)] };

function guard<T extends { container: HTMLElement }>(r: T, min: number): T {
  // the component must have rendered something of its own (the toast host counts as 1)
  expect(r.container.children.length).toBeGreaterThan(min);
  return r;
}
function setup(opts: { agents?: unknown[]; est?: Out | object } = {}) {
  on("GET /agents", opts.agents ?? AGENTS);
  on("GET /agents/run-estimates", (opts.est as object) ?? EST);
  on("POST /pulls/pr1/multi-agent-run", { body: { id: "mr1", pr_id: "pr1", status: "running" } });
}
function mount(props: Partial<React.ComponentProps<typeof AgentPicker>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return guard(render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={all as AbstractIntlMessages}>
        <ToastProvider>
          <AgentPicker prId="pr1" {...props} />
        </ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  ), 1);
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: msg("prReview.runReview.runReview") }));
  await screen.findByRole("button", { name: msg("runs.picker.clear") });
}
const box = (name: RegExp | string) => screen.getByRole("checkbox", { name });
const runBtn = (n: number) => screen.getByRole("button", { name: runLabel(n) }) as HTMLButtonElement;
const row = (name: string) => box(new RegExp(name)).closest("label") as HTMLElement;

describe("AgentPicker smoke (former RunReviewDropdown cases)", () => {
  it("AC-172 AC-38 renders the Run Review trigger", () => {
    setup();
    mount();
    expect(screen.getByRole("button", { name: msg("prReview.runReview.runReview") })).toBeInTheDocument();
  });

  it("AC-172 AC-44 a merged PR shows the merged warning and still allows a run", async () => {
    setup();
    mount({ warnMerged: true });
    await open();
    expect(screen.getByText(msg("prReview.runReview.mergedWarning"))).toBeInTheDocument();
    await vi.waitFor(() => expect(box(/Security/)).toBeChecked());
    fireEvent.click(runBtn(2));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
  });

  it("AC-172 AC-145 lists every workspace agent with a checkbox", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(3));
    for (const n of ["Security", "Style", "Legacy"]) expect(box(new RegExp(n))).toBeInTheDocument();
  });

  it("AC-172 AC-150 Configure agents navigates to /agents", async () => {
    setup();
    mount();
    await open();
    fireEvent.click(screen.getByText(msg("prReview.runReview.configureAgents")));
    expect(nav.push).toHaveBeenCalledWith("/agents");
  });
});

describe("AgentPicker selection and estimates", () => {
  it("AC-146 AC-147 preselects enabled agents; a disabled one is unchecked with the hint", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(box(/Security/)).toBeChecked());
    expect(box(/Style/)).toBeChecked();
    expect(box(/Legacy/)).not.toBeChecked();
    expect(within(row("Legacy")).getByText(msg("runs.picker.disabled"))).toBeInTheDocument();
  });

  it("AC-39 AC-26 shows ≈ duration from avg_duration_ms or noData when null", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(within(row("Security")).getByText(/≈/)).toBeInTheDocument());
    expect(within(row("Security")).queryByText(msg("runs.estimate.noData"))).toBeNull();
    expect(within(row("Style")).getByText(msg("runs.estimate.noData"))).toBeInTheDocument();
  });

  it("AC-136 attaches the scope tooltip to the estimates", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(within(row("Security")).getByText(/≈/)).toBeInTheDocument());
    expect(document.querySelector(`[title="${msg("runs.estimate.scope")}"]`)).not.toBeNull();
  });

  it("AC-40 AC-41 AC-149 labels the button with N, Clear unchecks all and disables it", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(runBtn(2).disabled).toBe(false));
    fireEvent.click(box(/Legacy/));
    expect(runBtn(3).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: msg("runs.picker.clear") }));
    for (const c of screen.getAllByRole("checkbox")) expect(c).not.toBeChecked();
    expect(runBtn(0).disabled).toBe(true);
  });

  it("AC-40 AC-149 more than 8 checked disables the run button", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => agent(`n${i}`, `Agent${i}`));
    setup({ agents: nine, est: { ...EST, agents: [] } });
    mount();
    await open();
    await vi.waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(9));
    expect(runBtn(9).disabled).toBe(true);
    fireEvent.click(box(/Agent8/));
    expect(runBtn(8).disabled).toBe(false);
  });

  it("AC-154 keeps the run button enabled when the estimates request fails", async () => {
    setup({ est: { status: 500, body: { error: { code: "x", message: "boom" } } } });
    mount();
    await open();
    await vi.waitFor(() => expect(box(/Security/)).toBeChecked());
    await vi.waitFor(() => expect(count("GET /agents/run-estimates")).toBe(1));
    expect(runBtn(2).disabled).toBe(false);
  });
});

describe("AgentPicker launch", () => {
  it("AC-42 AC-148 AC-74 posts the checked ids in list order (disabled included) with an Idempotency-Key, then navigates", async () => {
    setup();
    mount();
    await open();
    await vi.waitFor(() => expect(box(/Security/)).toBeChecked());
    fireEvent.click(box(/Legacy/));
    fireEvent.click(runBtn(3));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.body).toEqual({ agent_ids: ["a1", "a2", "a3"] });
    expect(posts()[0]!.headers["idempotency-key"]).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/repos/${REPO}/multi-agent?pr=pr1&run=mr1`));
  });

  it("AC-96 a pending launch disables the button and sends no second request", async () => {
    setup();
    let release!: () => void;
    on("POST /pulls/pr1/multi-agent-run", () =>
      new Promise<Out>((res) => {
        release = () => res({ body: { id: "mr1" } });
      }),
    );
    mount();
    await open();
    await vi.waitFor(() => expect(runBtn(2).disabled).toBe(false));
    const btn = runBtn(2);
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
    on("POST /pulls/pr1/multi-agent-run", {
      status: 409,
      body: { error: { code: "multi_agent_run_in_progress", message: "busy", details: { multi_agent_run_id: "mr9" } } },
    } as never);
    routes.set("POST /pulls/pr1/multi-agent-run", () => ({
      status: 409,
      body: { error: { code: "multi_agent_run_in_progress", message: "busy", details: { multi_agent_run_id: "mr9" } } },
    }));
    mount();
    await open();
    await vi.waitFor(() => expect(runBtn(2).disabled).toBe(false));
    fireEvent.click(runBtn(2));
    expect(await screen.findByText(msg("runs.errors.inProgress"))).toBeInTheDocument();
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/repos/${REPO}/multi-agent?pr=pr1&run=mr9`));
  });

  it.each([
    [400, "invalid"],
    [404, "notFound"],
    [422, "keyReused"],
    [429, "rateLimited"],
  ])("AC-97 a %i shows runs.errors.%s and keeps the selection", async (status, key) => {
    setup();
    routes.set("POST /pulls/pr1/multi-agent-run", () => ({ status, body: { error: { code: "e", message: "m" } } }));
    mount();
    await open();
    await vi.waitFor(() => expect(runBtn(2).disabled).toBe(false));
    const agentsBefore = count("GET /agents");
    fireEvent.click(runBtn(2));
    expect(await screen.findByText(msg(`runs.errors.${key}`))).toBeInTheDocument();
    expect(nav.push).not.toHaveBeenCalled();
    expect(box(/Security/)).toBeChecked();
    expect(box(/Legacy/)).not.toBeChecked();
    if (status === 404) await vi.waitFor(() => expect(count("GET /agents")).toBeGreaterThan(agentsBefore));
  });

  it("AC-97 AC-74 a network failure offers Retry that resends with the same key; a new action gets a new key", async () => {
    setup();
    let attempt = 0;
    routes.set("POST /pulls/pr1/multi-agent-run", () => {
      attempt += 1;
      if (attempt === 1) return new TypeError("fetch failed");
      if (attempt === 2) return { body: { id: "mr1" } };
      return { status: 400, body: { error: { code: "e", message: "m" } } };
    });
    mount();
    await open();
    await vi.waitFor(() => expect(runBtn(2).disabled).toBe(false));
    fireEvent.click(runBtn(2));
    expect(await screen.findByText(msg("runs.errors.network"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: msg("runs.errors.retry") }));
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    const [first, second] = posts().map((p) => p.headers["idempotency-key"]);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));

    // a brand-new user action (not a retry) must not reuse the key
    await open().catch(() => {});
    fireEvent.click(runBtn(2));
    await vi.waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]!.headers["idempotency-key"]).not.toBe(first);
  });
});
