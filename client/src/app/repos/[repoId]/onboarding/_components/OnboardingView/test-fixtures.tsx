import React from "react";
import { vi, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OnboardingState } from "@devdigest/shared";
import realOnboarding from "../../../../../../../messages/en/onboarding.json";
import commonMessages from "../../../../../../../messages/en/common.json";
import { OnboardingView } from "./OnboardingView";

export { commonMessages, realOnboarding };
export const REPO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/* Marker strings for the keys the SPEC names (onboarding.copyFailed, ...): the test asserts the view
   uses those keys. Wording the spec dictates (title, subtitle, Open, Share link...) comes from the real file. */
function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] =
      v && typeof v === "object" && cur && typeof cur === "object"
        ? deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}
export const MARKERS = {
  copyFailed: "MSG copyFailed",
  copied: "MSG copied",
  shareCopied: "MSG shareCopied",
  regenerating: "MSG regenerating",
  stale: "MSG stale",
  notCloned: "MSG notCloned",
  indexNotReady: "MSG indexNotReady",
  loadError: { title: "MSG loadError" },
  generate: { cta: "MSG generateCta" },
  unavailable: { no_run_facts: "MSG unavailable no_run_facts", index_partial: "MSG unavailable index_partial" },
  error: { llm_timeout: "MSG error llm_timeout", interrupted: "MSG error interrupted" },
  coverage: {
    indexCapped: "COV indexCapped",
    indexUnknown: "COV indexUnknown",
    pageRankOnly: "COV pageRankOnly",
    newerCheckout: "COV newerCheckout",
    ecosystem: "COV ecosystem",
    llmFailed: "COV llmFailed",
    snapshotChanged: "COV snapshotChanged",
  },
};
export const MESSAGES = {
  onboarding: deepMerge(realOnboarding as Record<string, unknown>, MARKERS) as AbstractIntlMessages,
  common: commonMessages,
};

export const SHA = "abc123def4567890abc123def4567890abc12345";

/* Async "appears" queries that fail with an AssertionError (not a RTL lookup error) when absent. */
export async function see<T>(q: () => T | null): Promise<T> {
  let found: T | null = null;
  await waitFor(() => {
    found = q();
    expect(found).not.toBeNull();
  });
  return found as T;
}
async function seeAll<T>(q: () => T[]): Promise<T[]> {
  let found: T[] = [];
  await waitFor(() => {
    found = q();
    expect(found.length).toBeGreaterThan(0);
  });
  return found;
}
export const ui = {
  text: (m: Parameters<typeof screen.queryByText>[0]) => see(() => screen.queryByText(m)),
  texts: (m: Parameters<typeof screen.queryAllByText>[0]) => seeAll(() => screen.queryAllByText(m)),
  role: (r: Parameters<typeof screen.queryByRole>[0], o?: Parameters<typeof screen.queryByRole>[1]) => see(() => screen.queryByRole(r, o)),
  testId: (id: string) => see(() => screen.queryByTestId(id)),
};

export type Json = Record<string, unknown>;
export function coverage(over: Json = {}): Json {
  return {
    index_status: "full",
    index_reason: null,
    files_indexed: 412,
    index_complete: true,
    index_bounded: null,
    hotness_available: true,
    llm: "ok",
    ecosystem: "js_ts",
    index_sha: SHA,
    head_sha: SHA,
    head_matches_index: true,
    snapshot: "consistent",
    manifests_read: ["package.json"],
    manifests_skipped: [],
    packages_included: 1,
    packages_total: 1,
    shed: { excerpts: 0, dependencies: 0, endpoints: 0, packages: 0 },
    redactions: { input: {}, output: {} },
    dropped: { paths: 0, tasks: 0, statements: 0, commands: 0, comments: 0, explanations: 0 },
    ...over,
  };
}
export function sections(over: Record<number, Json> = {}, bodyMd = "## Overview\n\nThe API layer talks to the store."): Json[] {
  const base: Json[] = [
    {
      kind: "architecture", status: "ok", reason: null, body_md: bodyMd,
      statements: [{ type: "stack", text: "TypeScript service on Fastify", evidence: ["file:package.json"] }],
      diagram: 'flowchart TD\n  n0["src"]',
    },
    {
      kind: "critical_paths", status: "ok", reason: null,
      items: [
        { id: "c0", path: "src/server.ts", explanation: "Boots the HTTP server" },
        { id: "c1", path: "src/router.ts", explanation: null },
      ],
    },
    {
      kind: "run_locally", status: "ok", reason: null,
      steps: [
        { id: "step:install", command: "pnpm install", comment: "install deps" },
        { id: "step:script:dev", command: "pnpm dev", comment: null },
      ],
    },
    { kind: "reading_path", status: "ok", reason: null, items: [{ id: "r0", path: "src/index.ts", explanation: "Entry point of the app" }] },
    {
      kind: "first_tasks", status: "ok", reason: null,
      items: [{ title: "Add a health test", description: "Cover the health route", kind: "add_test", evidence: ["file:src/server.ts"], paths: ["src/server.ts"] }],
    },
  ];
  return base.map((s, i) => ({ ...s, ...(over[i] ?? {}) }));
}
export function state(o: { cov?: Json; secs?: Json[]; tour?: boolean; gen?: Json | null; stale?: boolean; cooldown?: number | null; generatedAt?: string } = {}): Json {
  const cov = o.cov ?? coverage();
  const withTour = o.tour ?? true;
  const raw = {
    tour: withTour
      ? {
          json: { sections: o.secs ?? sections() },
          generated_at: o.generatedAt ?? new Date(Date.now() - 3 * 3600_000).toISOString(),
          index_sha: SHA, head_sha: SHA, model: "gpt-test", tokens_in: 10, tokens_out: 20, coverage: cov,
        }
      : null,
    latest_generation:
      o.gen === undefined
        ? withTour
          ? { generation_id: "g1", status: "succeeded", error: null, requested_at: "2026-12-09T10:00:00Z", started_at: "2026-12-09T10:00:01Z", finished_at: "2026-12-09T10:00:30Z", model: "gpt-test", tokens_in: 10, tokens_out: 20, coverage: cov }
          : null
        : o.gen,
    stale: o.stale ?? false,
    cooldown_retry_after_seconds: o.cooldown ?? null,
  };
  return OnboardingState.parse(raw) as unknown as Json; // fixture must satisfy the contract
}
export function gen(status: string, error: string | null = null): Json {
  return { generation_id: "g2", status, error, requested_at: "2026-12-09T10:00:00Z", started_at: null, finished_at: null, model: null, tokens_in: null, tokens_out: null, coverage: null };
}

type Reply = { status?: number; body?: unknown };
export function startServer(opts: { get?: () => Reply; post?: () => Reply; indexState?: () => Reply; resync?: () => Reply } = {}) {
  const calls: { method: string; path: string }[] = [];
  const h = {
    get: opts.get ?? (() => ({ body: state() })),
    post: opts.post ?? (() => ({ status: 202, body: { generation_id: "g2", status: "queued" } })),
    indexState: opts.indexState ?? (() => ({ body: { status: "full", filesIndexed: 412, filesSkipped: 0, lastIndexedSha: SHA, updatedAt: "2026-12-09T10:00:00Z" } })),
    resync: opts.resync ?? (() => ({ status: 202, body: { status: "queued" } })),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const path = decodeURIComponent(u.pathname);
      calls.push({ method, path });
      let r: Reply = { status: 404, body: { error: { code: "not_found", message: "nope" } } };
      if (path === `/repos/${REPO}/onboarding` && method === "GET") r = h.get();
      else if (path === `/repos/${REPO}/onboarding` && method === "POST") r = h.post();
      else if (path === `/repos/${REPO}/index-state` && method === "GET") r = h.indexState();
      else if (path === `/repos/${REPO}/resync` && method === "POST") r = h.resync();
      const status = r.status ?? 200;
      return { ok: status < 400, status, statusText: String(status), json: async () => r.body } as Response;
    }),
  );
  return { calls, h, count: (path: string, method = "GET") => calls.filter((c) => c.path === path && c.method === method).length };
}
export const OB = `/repos/${REPO}/onboarding`;

export function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        <OnboardingView repoId={REPO} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
export const cards = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>("button[aria-expanded]"));
