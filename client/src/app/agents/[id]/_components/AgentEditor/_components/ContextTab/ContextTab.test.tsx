import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ContextAttachment, SetContextAttachmentsInput, SpecFile } from "@devdigest/shared";
import contextMessages from "../../../../../../../../messages/en/context.json";
import agentsMessages from "../../../../../../../../messages/en/agents.json";
import commonMessages from "../../../../../../../../messages/en/common.json";

// The app shell's active repo is the only thing mocked besides the network (fetch).
const shell = vi.hoisted(() => ({ activeRepo: null as unknown, repos: [] as unknown[] }));
vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => ({
    repoId: (shell.activeRepo as { id?: string } | null)?.id ?? null,
    setRepoId: () => {},
    repos: shell.repos,
    activeRepo: shell.activeRepo,
    reposLoaded: true,
  }),
  useRepoNotFound: () => false,
  RepoProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  usePathname: () => "/agents/x",
  useSearchParams: () => new URLSearchParams(),
}));

import { ContextTab } from "./ContextTab";

const MESSAGES = { context: contextMessages, agents: agentsMessages, common: commonMessages };
const AGENT = "22222222-2222-4222-8222-222222222222";
const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const R2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REPO1 = { id: R1, full_name: "acme/payments-api", owner: "acme", name: "payments-api" };
const REPO2 = { id: R2, full_name: "acme/billing", owner: "acme", name: "billing" };

const doc = (path: string, tokens: number, patch: Partial<SpecFile> = {}): SpecFile => ({
  path,
  type: (path.split("/")[0] as SpecFile["type"]) ?? "other",
  tokens,
  too_large: false,
  excerpt: `Excerpt of ${path}: must not import db directly`,
  ...patch,
});
const ARCH = doc("docs/architecture.md", 120);
const API = doc("specs/public-api.md", 80);
const LESS = doc("insights/lessons.md", 40);
const BIG = doc("docs/huge.md", 9000, { too_large: true });
const DOCS = [ARCH, BIG, LESS, API]; // sorted by path
const BILLING = doc("docs/billing.md", 10);

const att = (path: string, patch: Partial<ContextAttachment> = {}): ContextAttachment => ({
  path,
  order: 0,
  origin: "agent",
  skill_id: null,
  status: "included",
  reason: null,
  tokens: DOCS.find((d) => d.path === path)?.tokens ?? null,
  ...patch,
});

type Gate = { promise: Promise<void>; release: () => void; fail: boolean };
const gate = (): Gate => {
  const g = { fail: false } as Gate;
  g.promise = new Promise<void>((r) => (g.release = r));
  return g;
};

/** Stateful fake API behind a stubbed global fetch. */
function startServer(initial: { items?: ContextAttachment[] } = {}) {
  const state = {
    items: { [R1]: initial.items ?? [], [R2]: [] } as Record<string, ContextAttachment[]>,
    docs: { [R1]: DOCS, [R2]: [BILLING] } as Record<string, SpecFile[]>,
    hang: false,
    listStatus: 200,
    attachStatus: 200,
    gate: null as Gate | null,
  };
  const calls: { method: string; path: string; search: string; body: SetContextAttachmentsInput }[] = [];
  const never = () => new Promise<never>(() => {});
  const err = (status: number) => ({ ok: false, status, statusText: String(status), json: async () => ({ error: { code: "boom", message: "boom" } }) }) as Response;
  const ok = (body: unknown) => ({ ok: true, status: 200, statusText: "OK", json: async () => body }) as Response;
  const listOf = (repoId: string) => {
    const items = state.items[repoId] ?? [];
    return {
      repo_id: repoId,
      items,
      total_tokens: items.reduce((n, i) => n + (i.status === "included" ? (i.tokens ?? 0) : 0), 0),
    };
  };
  const spy = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: decodeURIComponent(u.pathname), search: u.search, body });
    const docsM = u.pathname.match(/^\/repos\/([^/]+)\/context$/);
    if (method === "GET" && docsM) {
      if (state.hang) return never();
      if (state.listStatus !== 200) return err(state.listStatus);
      return ok(state.docs[docsM[1]!] ?? []);
    }
    if (u.pathname === `/agents/${AGENT}/context`) {
      if (method === "GET") {
        if (state.hang) return never();
        if (state.attachStatus !== 200) return err(state.attachStatus);
        return ok(listOf(u.searchParams.get("repo_id")!));
      }
      if (method === "PUT") {
        const g = state.gate;
        if (g) {
          await g.promise;
          if (g.fail) return err(500);
        }
        const repoId = body.repo_id as string;
        const inherited = (state.items[repoId] ?? []).filter((i) => i.skill_id !== null);
        const known = new Set((state.docs[repoId] ?? []).map((d) => d.path));
        state.items[repoId] = [
          ...(body.paths as string[]).map((p, order) =>
            known.has(p) ? att(p, { order }) : att(p, { order, status: "skipped", reason: "not_found", tokens: null }),
          ),
          ...inherited,
        ];
        return ok(listOf(repoId));
      }
    }
    return err(404);
  });
  vi.stubGlobal("fetch", spy);
  const puts = () => calls.filter((c) => c.method === "PUT");
  return { state, calls, puts };
}

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        {children}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  return render(<ContextTab agentId={AGENT} />, { wrapper });
}

const box = (name: RegExp) => see(() => screen.queryByRole("checkbox", { name }));

beforeEach(() => {
  shell.activeRepo = REPO1;
  shell.repos = [REPO1, REPO2];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Presence helpers that fail with a plain assertion (not a Testing Library lookup error). */
const got = <T extends HTMLElement>(el: T | null): T => {
  expect(el).not.toBeNull();
  return el as T;
};
const gotAll = <T extends HTMLElement>(els: T[]): T[] => {
  expect(els.length).toBeGreaterThan(0);
  return els;
};
const see = async <T extends HTMLElement>(q: () => T | null): Promise<T> => {
  await waitFor(() => expect(q()).not.toBeNull());
  return q() as T;
};

describe("agent ContextTab", () => {
  it("AC-10 lists every discovered document with checkbox, name, tokens, eye button and a case-insensitive filter", async () => {
    startServer();
    renderTab();
    for (const re of [/architecture\.md/, /huge\.md/, /lessons\.md/, /public-api\.md/]) {
      expect(await box(re)).toBeInTheDocument();
    }
    expect(got(screen.queryByText("architecture.md"))).toBeInTheDocument();
    expect(got(screen.queryByText("≈ 120 tokens"))).toBeInTheDocument();
    expect(gotAll(screen.queryAllByRole("button", { name: /excerpt/i }))).toHaveLength(4);
    fireEvent.change(got(screen.queryByRole("textbox")), { target: { value: "ARCH" } });
    expect(screen.queryByRole("checkbox", { name: /lessons\.md/ })).toBeNull();
    expect(got(screen.queryByRole("checkbox", { name: /architecture\.md/ }))).toBeInTheDocument();
  });

  it("AC-11 eye button expands the excerpt as plain text and collapses on the second click", async () => {
    startServer();
    renderTab();
    await box(/architecture\.md/);
    const eye = gotAll(screen.queryAllByRole("button", { name: /excerpt/i }))[0]!;
    expect(screen.queryByText(/Excerpt of docs\/architecture\.md/)).toBeNull();
    fireEvent.click(eye);
    expect(await see(() => screen.queryByText(/Excerpt of docs\/architecture\.md/))).toBeInTheDocument();
    expect(eye).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(eye);
    expect(screen.queryByText(/Excerpt of docs\/architecture\.md/)).toBeNull();
  });

  it("AC-12 checking a document shows it attached at once and reverts when the request fails (refetch never resolves)", async () => {
    const srv = startServer();
    renderTab();
    const cb = await box(/architecture\.md/);
    expect(cb).not.toBeChecked();
    srv.state.hang = true; // after the first load every GET hangs, so the revert cannot come from a refetch
    srv.state.gate = gate();
    fireEvent.click(cb);
    await waitFor(() => expect(got(screen.queryByRole("checkbox", { name: /architecture\.md/ }))).toBeChecked());
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["docs/architecture.md"] });
    srv.state.gate.fail = true;
    srv.state.gate.release();
    await waitFor(() => expect(got(screen.queryByRole("checkbox", { name: /architecture\.md/ }))).not.toBeChecked());
  });

  it("AC-21 a successful attach refetches the attachment data and shows the recomputed N and T", async () => {
    const srv = startServer();
    renderTab();
    fireEvent.click(await box(/architecture\.md/));
    fireEvent.click(await box(/public-api\.md/));
    await waitFor(() => expect(got(screen.queryByText("2 of 4 attached"))).toBeInTheDocument());
    expect(got(screen.queryByText("≈ 200 tokens"))).toBeInTheDocument();
    const gets = srv.calls.filter((c) => c.method === "GET" && c.path === `/agents/${AGENT}/context`);
    expect(gets.length).toBeGreaterThanOrEqual(2);
    expect(gets[0]!.search).toContain(`repo_id=${R1}`);
  });

  it("AC-13 unchecking a directly attached document sends the list without it", async () => {
    const srv = startServer({ items: [att("docs/architecture.md"), att("specs/public-api.md", { order: 1 })] });
    renderTab();
    const cb = await box(/architecture\.md/);
    await waitFor(() => expect(cb).toBeChecked());
    fireEvent.click(cb);
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["specs/public-api.md"] });
    await waitFor(() => expect(got(screen.queryByRole("checkbox", { name: /architecture\.md/ }))).not.toBeChecked());
  });

  it("AC-14 Alt+ArrowDown / Alt+ArrowUp on a focused own row persists the new order", async () => {
    const srv = startServer({ items: [att("docs/architecture.md"), att("specs/public-api.md", { order: 1 })] });
    renderTab();
    const first = await box(/architecture\.md/);
    await waitFor(() => expect(first).toBeChecked());
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["specs/public-api.md", "docs/architecture.md"] });
    // the moved row is now second; move it back up
    await waitFor(() => expect(gotAll(screen.queryAllByRole("checkbox", { checked: true }))[0]).toHaveAccessibleName(/public-api\.md/));
    const moved = got(screen.queryByRole("checkbox", { name: /architecture\.md/ }));
    moved.focus();
    fireEvent.keyDown(moved, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(srv.puts()).toHaveLength(2));
    expect(srv.puts()[1]!.body).toEqual({ repo_id: R1, paths: ["docs/architecture.md", "specs/public-api.md"] });
  });

  it("AC-15 header shows N of M attached and the total tokens of non-skipped effective documents", async () => {
    startServer({
      items: [
        att("docs/architecture.md"),
        att("docs/removed.md", { order: 1, status: "skipped", reason: "not_found", tokens: null }),
        att("specs/public-api.md", { origin: "security-rules", skill_id: "sk-1" }),
      ],
    });
    renderTab();
    expect(await see(() => screen.queryByText("3 of 4 attached"))).toBeInTheDocument();
    expect(got(screen.queryByText("≈ 200 tokens"))).toBeInTheDocument();
  });

  it("AC-16 a skill-inherited document is attached, labelled via <skill> with a non-editable checkbox, shown once", async () => {
    startServer({ items: [att("specs/public-api.md", { origin: "security-rules", skill_id: "sk-1" })] });
    renderTab();
    const cb = await box(/public-api\.md/);
    await waitFor(() => expect(cb).toBeChecked());
    expect(cb).toBeDisabled();
    expect(got(screen.queryByText("via security-rules"))).toBeInTheDocument();
    expect(gotAll(screen.queryAllByText("public-api.md"))).toHaveLength(1);
  });

  it("AC-19 shows the repo scope hint with the active repo name and reloads when the active repo changes", async () => {
    const srv = startServer();
    const view = renderTab();
    expect(
      await see(() => screen.queryByText("Attachments apply only to reviews of pull requests in acme/payments-api.")),
    ).toBeInTheDocument();
    shell.activeRepo = REPO2;
    view.rerender(<ContextTab agentId={AGENT} />);
    expect(
      await see(() => screen.queryByText("Attachments apply only to reviews of pull requests in acme/billing.")),
    ).toBeInTheDocument();
    expect(await box(/billing\.md/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /architecture\.md/ })).toBeNull();
    expect(srv.calls.some((c) => c.path === `/repos/${R2}/context`)).toBe(true);
    expect(srv.calls.some((c) => c.path === `/agents/${AGENT}/context` && c.search.includes(R2))).toBe(true);
  });

  it("AC-20 a workspace without repos shows a link to add a repository and no document list", async () => {
    const srv = startServer();
    shell.activeRepo = null;
    shell.repos = [];
    renderTab();
    expect(await see(() => screen.queryByRole("link"))).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(srv.calls.filter((c) => c.path.endsWith("/context"))).toHaveLength(0);
  });

  it("AC-22 every token figure is prefixed with ≈", async () => {
    startServer();
    renderTab();
    await box(/architecture\.md/);
    const figures = gotAll(screen.queryAllByText(/tokens/));
    expect(figures.length).toBeGreaterThan(0);
    for (const el of figures) expect(el.textContent).toMatch(/^≈/);
  });

  it("AC-23 an attached path that is no longer discovered shows skipped + reason + Detach and is excluded from the total", async () => {
    const srv = startServer({
      items: [att("docs/architecture.md"), att("docs/removed.md", { order: 1, status: "skipped", reason: "not_found", tokens: null })],
    });
    renderTab();
    expect(await see(() => screen.queryByText(/removed\.md/))).toBeInTheDocument();
    expect(got(screen.queryByText(/skipped/i))).toBeInTheDocument();
    expect(got(screen.queryByText(/not.?found/i))).toBeInTheDocument();
    // total (header) and the architecture row both read 120: the skipped path adds nothing
    expect(gotAll(screen.queryAllByText("≈ 120 tokens"))).toHaveLength(2);
    fireEvent.click(got(screen.queryByRole("button", { name: /detach/i })));
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["docs/architecture.md"] });
  });

  it("EC-9 (AC-23) a document over 64 KiB has a disabled checkbox; when attached it shows skipped (too_large)", async () => {
    startServer({ items: [att("docs/huge.md", { status: "skipped", reason: "too_large", tokens: null })] });
    renderTab();
    expect(await box(/huge\.md/)).toBeDisabled();
    expect(got(screen.queryByText(/too.?large/i))).toBeInTheDocument();
  });

  it("AC-7 shows skeleton rows and the ≈ … placeholder (never 0) while loading", async () => {
    const srv = startServer();
    srv.state.hang = true;
    const { container } = renderTab();
    await waitFor(() => expect(container.querySelectorAll(".skeleton").length).toBeGreaterThan(0));
    expect(gotAll(screen.queryAllByText("≈ …")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/≈ 0/)).toBeNull();
  });

  it("AC-8 shows the empty state when no documents are discovered", async () => {
    const srv = startServer();
    srv.state.docs[R1] = [];
    renderTab();
    expect(await see(() => screen.queryByText("No spec files yet"))).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("AC-9 a failing document list shows the load error and Retry repeats the request", async () => {
    const srv = startServer();
    srv.state.listStatus = 500;
    renderTab();
    expect(await see(() => screen.queryByText("Couldn’t load specs"))).toBeInTheDocument();
    const before = srv.calls.filter((c) => c.path === `/repos/${R1}/context`).length;
    srv.state.listStatus = 200;
    fireEvent.click(got(screen.queryByRole("button", { name: /retry/i })));
    expect(await box(/architecture\.md/)).toBeInTheDocument();
    expect(srv.calls.filter((c) => c.path === `/repos/${R1}/context`).length).toBeGreaterThan(before);
  });

  it("EC-11 (AC-9) a failing attachment request shows the load error with Retry and never a false 0 total", async () => {
    const srv = startServer();
    srv.state.attachStatus = 503;
    renderTab();
    expect(await see(() => screen.queryByText("Couldn’t load specs"))).toBeInTheDocument();
    expect(got(screen.queryByRole("button", { name: /retry/i }))).toBeInTheDocument();
    expect(screen.queryByText(/≈ 0/)).toBeNull();
  });

  it("EC-20 (AC-14) keyboard-only: checkboxes are focusable and toggle, Alt+Arrow reorders", async () => {
    const srv = startServer({ items: [att("docs/architecture.md"), att("specs/public-api.md", { order: 1 })] });
    renderTab();
    const cb = await box(/lessons\.md/);
    cb.focus();
    expect(cb).toHaveFocus(); // not tabindex=-1 / disabled
    fireEvent.click(cb); // what Space does on a native checkbox
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body.paths).toContain("insights/lessons.md");
    const own = got(screen.queryByRole("checkbox", { name: /architecture\.md/ }));
    own.focus();
    fireEvent.keyDown(own, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(srv.puts()).toHaveLength(2));
  });

  it("EC-25 (AC-12) an attach sent for the previous repo completes for that repo while the tab shows only the new repo", async () => {
    const srv = startServer();
    srv.state.gate = gate();
    const view = renderTab();
    fireEvent.click(await box(/architecture\.md/));
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["docs/architecture.md"] });
    shell.activeRepo = REPO2;
    view.rerender(<ContextTab agentId={AGENT} />);
    expect(await box(/billing\.md/)).not.toBeChecked();
    srv.state.gate.release();
    await waitFor(() => expect(srv.state.items[R1]!.map((i) => i.path)).toEqual(["docs/architecture.md"]));
    expect(await see(() => screen.queryByText("0 of 1 attached"))).toBeInTheDocument();
    expect(srv.state.items[R2]).toEqual([]);
  });

  it("EC-26 (AC-19) with a stale active repo the tab falls back to the first repo; with no repos it shows the no-repos state", async () => {
    startServer();
    shell.activeRepo = null; // active repo id no longer exists
    shell.repos = [REPO2, REPO1];
    renderTab();
    expect(
      await see(() => screen.queryByText("Attachments apply only to reviews of pull requests in acme/billing.")),
    ).toBeInTheDocument();
    expect(await box(/billing\.md/)).toBeInTheDocument();
  });
});
