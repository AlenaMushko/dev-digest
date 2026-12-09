import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import commonMessages from "../../../../../../../messages/en/common.json";
import { REPO, SHA, OB, ui, state, gen, coverage, sections, startServer, renderView, cards, type Json } from "./test-fixtures";

const shell = vi.hoisted(() => ({
  value: {
    repoId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    setRepoId: () => {},
    repos: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", full_name: "acme/payments-api" }],
    activeRepo: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", full_name: "acme/payments-api" },
    reposLoaded: true,
  },
}));
vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => shell.value,
  useRepoNotFound: () => false,
  RepoProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  usePathname: () => "/repos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/onboarding",
  useSearchParams: () => new URLSearchParams(),
}));
const mermaid = vi.hoisted(() => ({ fail: false }));
vi.mock("mermaid", () => ({
  default: {
    initialize: () => {},
    parse: async () => {
      if (mermaid.fail) throw new Error("mermaid exploded");
      return true;
    },
    render: async () => ({ svg: '<svg data-testid="diagram-svg"></svg>' }),
  },
}));


beforeEach(() => {
  mermaid.fail = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("OnboardingView rendering (AC-37, EC-24)", () => {
  it("AC-37 renders the title, five cards in order and every item with its explanation", async () => {
    startServer();
    const { container } = renderView();
    expect(await ui.text(/Onboarding for .*payments-api/)).toBeInTheDocument();
    const order = [/architecture/i, /critical/i, /run locally|how to run/i, /reading/i, /first tasks/i];
    const heads = cards(container);
    expect(heads).toHaveLength(5);
    order.forEach((re, i) => expect(heads[i]!.textContent).toMatch(re));
    expect(screen.getByText("TypeScript service on Fastify")).toBeInTheDocument();
    expect(screen.getByText("Boots the HTTP server")).toBeInTheDocument();
    expect(screen.getByText("src/router.ts")).toBeInTheDocument();
    expect(screen.getByText(/pnpm install/)).toBeInTheDocument();
    expect(screen.getByText("Entry point of the app")).toBeInTheDocument();
    expect(screen.getByText("Add a health test")).toBeInTheDocument();
    expect(screen.getByText("Cover the health route")).toBeInTheDocument();
  });

  it("AC-37 renders architecture Markdown as formatted content and the diagram through mermaid", async () => {
    startServer();
    renderView();
    expect(await ui.role("heading", { name: "Overview" })).toBeInTheDocument();
    expect(await ui.testId("diagram-svg")).toBeInTheDocument();
  });

  it("EC-24 (AC-37) a diagram that fails to render leaves the card without a diagram and without an error", async () => {
    mermaid.fail = true;
    startServer();
    renderView();
    expect(await ui.role("heading", { name: "Overview" })).toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByTestId("diagram-svg")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/mermaid|syntax error|exploded/i)).toBeNull();
  });
});

describe("OnboardingView regenerate + polling (AC-44, AC-45)", () => {
  it("AC-44 Regenerate is enabled when the generation succeeded and no cooldown applies", async () => {
    startServer();
    renderView();
    const btn = await ui.role("button", { name: /^regenerate$/i });
    expect(btn).toBeEnabled();
  });

  it("AC-44 Regenerate is disabled and labelled onboarding.regenerating while the status is running", async () => {
    startServer({ get: () => ({ body: state({ gen: gen("running") }) }) });
    renderView();
    const btn = await ui.role("button", { name: "MSG regenerating" });
    expect(btn).toBeDisabled();
  });

  it("AC-44 Regenerate is disabled with the status queued", async () => {
    startServer({ get: () => ({ body: state({ gen: gen("queued") }) }) });
    renderView();
    expect(await ui.role("button", { name: "MSG regenerating" })).toBeDisabled();
  });

  it("AC-44 Regenerate is disabled with the remaining seconds while GET reports a cooldown", async () => {
    startServer({ get: () => ({ body: state({ cooldown: 42 }) }) });
    renderView();
    const btn = await ui.role("button", { name: /42/ });
    expect(btn).toBeDisabled();
  });

  it("AC-44 the cooldown counts down locally and Regenerate is enabled again when it ends (plan D10)", async () => {
    vi.useFakeTimers();
    startServer({ get: () => ({ body: state({ cooldown: 5 }) }) });
    renderView();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(screen.queryByRole("button", { name: /5/ })).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.queryByRole("button", { name: /\b5\b/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /[1-3]/ })).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.queryByRole("button", { name: /^regenerate$/i })).not.toBeNull();
  });

  it("AC-44 a 429 onboarding_cooldown on Regenerate disables the button with the retry seconds", async () => {
    startServer({
      post: () => ({ status: 429, body: { error: { code: "onboarding_cooldown", message: "wait", details: { retry_after_seconds: 37 } } } }),
    });
    renderView();
    fireEvent.click(await ui.role("button", { name: /^regenerate$/i }));
    const btn = await ui.role("button", { name: /37/ });
    expect(btn).toBeDisabled();
  });

  it("AC-44 status never shows the Generate call-to-action instead of the sections", async () => {
    const api = startServer({ get: () => ({ body: state({ tour: false }) }) });
    const { container } = renderView();
    const cta = await ui.texts("MSG generateCta");
    expect(cta.length).toBeGreaterThan(0);
    expect(cards(container)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "MSG generateCta" }));
    await waitFor(() => expect(api.count(OB, "POST")).toBe(1));
  });

  it("AC-45 polls GET about every 2 s while running and stops at a terminal status, then shows the new tour", async () => {
    vi.useFakeTimers();
    let running = true;
    const api = startServer({
      get: () => ({ body: running ? state({ tour: false, gen: gen("running") }) : state() }),
    });
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    renderView();
    await flush(10);
    expect(api.count(OB)).toBe(1);
    await flush(1000); // t ~ 1.0 s: well before the first interval
    expect(api.count(OB)).toBe(1);
    await flush(1100); // t ~ 2.1 s
    expect(api.count(OB)).toBeGreaterThanOrEqual(2);
    const afterFirst = api.count(OB);
    await flush(2100); // one more interval
    expect(api.count(OB)).toBeGreaterThan(afterFirst);
    running = false;
    await flush(2100);
    expect(screen.getByText(/The API layer talks to the store/)).toBeInTheDocument();
    const settled = api.count(OB);
    await flush(10_000);
    expect(api.count(OB)).toBe(settled);
  });

  it("AC-45 stops polling on unmount", async () => {
    vi.useFakeTimers();
    const api = startServer({ get: () => ({ body: state({ gen: gen("queued") }) }) });
    const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const { unmount } = renderView();
    await flush(10);
    await flush(2100);
    expect(api.count(OB)).toBeGreaterThanOrEqual(2);
    unmount();
    const atUnmount = api.count(OB);
    await flush(10_000);
    expect(api.count(OB)).toBe(atUnmount);
  });
});

describe("OnboardingView subtitle (AC-46)", () => {
  const subtitle = () => ui.text(/Generated from index of 412 files/);

  it("AC-46 shows files_indexed and the last refreshed time, no 'bounded' for a full complete index", async () => {
    startServer();
    renderView();
    const el = await subtitle();
    expect(el.textContent).toMatch(/Generated from index of 412 files · last refreshed .+/);
    expect(el.textContent).not.toMatch(/bounded/i);
  });

  it("AC-46 appends ' · bounded' when index_status is partial", async () => {
    startServer({ get: () => ({ body: state({ cov: coverage({ index_status: "partial" }) }) }) });
    renderView();
    expect((await subtitle()).textContent).toMatch(/ · bounded/);
  });

  it("AC-46 appends ' · bounded' when the reason is repo_too_large", async () => {
    startServer({ get: () => ({ body: state({ cov: coverage({ index_status: "degraded", index_reason: "repo_too_large" }) }) }) });
    renderView();
    expect((await subtitle()).textContent).toMatch(/ · bounded/);
  });

  it("AC-46 appends ' · bounded' when index_complete is false", async () => {
    startServer({ get: () => ({ body: state({ cov: coverage({ index_complete: false }) }) }) });
    renderView();
    expect((await subtitle()).textContent).toMatch(/ · bounded/);
  });
});

describe("OnboardingView statuses (AC-47)", () => {
  it("AC-47 shows the onboarding.stale badge when stale is true", async () => {
    startServer({ get: () => ({ body: state({ stale: true }) }) });
    renderView();
    expect(await ui.text("MSG stale")).toBeInTheDocument();
  });

  it("AC-47 does not show the stale badge when stale is false", async () => {
    startServer();
    renderView();
    await ui.text(/Generated from index of 412 files/);
    expect(screen.queryByText("MSG stale")).toBeNull();
  });

  it("AC-47 shows a banner with the error message and still the previous tour when the last generation failed", async () => {
    startServer({ get: () => ({ body: state({ gen: gen("failed", "llm_timeout") }) }) });
    renderView();
    expect(await ui.text("MSG error llm_timeout")).toBeInTheDocument();
    expect(screen.getByText(/The API layer talks to the store/)).toBeInTheDocument();
  });

  it("AC-47 shows a degraded badge on a degraded section", async () => {
    startServer({ get: () => ({ body: state({ secs: sections({ 1: { status: "degraded", reason: "index_partial" } }) }) }) });
    renderView();
    expect(await ui.text(/degraded/i)).toBeInTheDocument();
  });

  it("AC-47 shows onboarding.unavailable.<reason> on an unavailable section", async () => {
    startServer({
      get: () => ({ body: state({ secs: sections({ 2: { status: "unavailable", reason: "no_run_facts", steps: [] } }) }) }),
    });
    renderView();
    expect(await ui.text("MSG unavailable no_run_facts")).toBeInTheDocument();
  });

  it("AC-47 shows the coverage line when a section is not ok", async () => {
    startServer({
      get: () => ({ body: state({ secs: sections({ 2: { status: "unavailable", reason: "no_run_facts", steps: [] } }) }) }),
    });
    renderView();
    await ui.text("MSG unavailable no_run_facts");
    expect(screen.getAllByText(/COV /).length).toBeGreaterThan(0);
  });

  it("AC-47 shows the coverage line when llm = failed", async () => {
    startServer({ get: () => ({ body: state({ cov: coverage({ llm: "failed" }) }) }) });
    renderView();
    expect(await ui.text(/COV llmFailed/)).toBeInTheDocument();
  });
});

describe("OnboardingView page states (AC-48)", () => {
  it("AC-48 shows a skeleton while loading", async () => {
    startServer({ get: () => ({ status: 200, body: state() }) });
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { container } = renderView();
    expect(container.querySelector(".skeleton")).not.toBeNull();
    expect(screen.queryByText(/Onboarding for/)).toBeNull();
  });

  it("AC-48 shows onboarding.loadError with Retry on a 500, and Retry refetches", async () => {
    const api = startServer({ get: () => ({ status: 500, body: { error: { code: "internal", message: "boom" } } }) });
    renderView();
    expect(await ui.text("MSG loadError")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() => expect(api.count(OB)).toBe(2));
  });

  it("AC-48 shows onboarding.loadError on a network failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("failed to fetch"); }));
    renderView();
    expect(await ui.text("MSG loadError")).toBeInTheDocument();
  });

  it("AC-48 shows the RepoNotFound view on a 404", async () => {
    startServer({ get: () => ({ status: 404, body: { error: { code: "not_found", message: "no repo" } } }) });
    renderView();
    expect(await ui.text(commonMessages.repoNotFound.title)).toBeInTheDocument();
    expect(screen.queryByText("MSG loadError")).toBeNull();
  });

  it("AC-48 shows onboarding.notCloned with a Resync action when generating fails with repo_not_cloned", async () => {
    const api = startServer({
      get: () => ({ body: state({ tour: false }) }),
      post: () => ({ status: 422, body: { error: { code: "repo_not_cloned", message: "not cloned" } } }),
    });
    renderView();
    fireEvent.click(await ui.role("button", { name: "MSG generateCta" }));
    expect(await ui.text("MSG notCloned")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /resync/i }));
    await waitFor(() => expect(api.count(`/repos/${REPO}/resync`, "POST")).toBe(1));
  });

  it("AC-48 shows the indexNotReady hint when never generated and the index is not full", async () => {
    startServer({
      get: () => ({ body: state({ tour: false }) }),
      indexState: () => ({ body: { status: "partial", filesIndexed: 5000, filesSkipped: 10, lastIndexedSha: SHA, updatedAt: "2026-12-09T10:00:00Z" } }),
    });
    renderView();
    expect(await ui.text("MSG indexNotReady")).toBeInTheDocument();
  });

  it("AC-48 shows the indexNotReady hint when never generated and there is no index at all", async () => {
    startServer({ get: () => ({ body: state({ tour: false }) }) , indexState: () => ({ status: 404, body: { error: { code: "not_found", message: "no index" } } }) });
    renderView();
    expect(await ui.text("MSG indexNotReady")).toBeInTheDocument();
  });

  it("AC-48 does not show the indexNotReady hint when never generated and the index is full", async () => {
    startServer({ get: () => ({ body: state({ tour: false }) }) });
    renderView();
    await ui.texts("MSG generateCta");
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByText("MSG indexNotReady")).toBeNull();
  });
});

describe("OnboardingView coverage line (AC-66)", () => {
  const cases: [string, Json, RegExp][] = [
    ["llm failed", { llm: "failed" }, /COV llmFailed/],
    ["snapshot changed", { snapshot: "changed" }, /COV snapshotChanged/],
    ["index_complete false", { index_complete: false }, /COV indexCapped/],
    ["index_complete null", { index_complete: null }, /COV indexUnknown/],
    ["hotness unavailable", { hotness_available: false }, /COV pageRankOnly/],
    ["head differs from index", { head_matches_index: false }, /COV newerCheckout/],
  ];
  for (const [label, over, re] of cases) {
    it(`AC-66 shows the coverage line when ${label}`, async () => {
      startServer({ get: () => ({ body: state({ cov: coverage(over) }) }) });
      renderView();
      expect(await ui.text(re)).toBeInTheDocument();
    });
  }

  it("AC-66 shows the coverage line when any section is not ok", async () => {
    startServer({ get: () => ({ body: state({ secs: sections({ 3: { status: "degraded", reason: "index_partial" } }) }) }) });
    renderView();
    await ui.text(/Generated from index of 412 files/);
    expect(screen.getAllByText(/COV /).length).toBeGreaterThan(0);
  });

  it("AC-66 shows no coverage line when everything is ok, complete, consistent and ranked with hotness", async () => {
    startServer();
    renderView();
    await ui.text(/Generated from index of 412 files/);
    expect(screen.queryByText(/COV /)).toBeNull();
  });
});
