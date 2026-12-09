import { describe, it, expect, afterEach, vi } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SpecFile } from "@devdigest/shared";
import contextMessages from "../../../../../../../messages/en/context.json";
import commonMessages from "../../../../../../../messages/en/common.json";

const REPO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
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
  usePathname: () => `/repos/${REPO}/context`,
  useSearchParams: () => new URLSearchParams(),
}));

import { ProjectContextView } from "./ProjectContextView";

const MESSAGES = { context: contextMessages, common: commonMessages };
const ARCH: SpecFile = { path: "docs/architecture.md", type: "docs", tokens: 120, too_large: false, excerpt: "Architecture" };
const API: SpecFile = { path: "specs/public-api.md", type: "specs", tokens: 80, too_large: false, excerpt: "API" };
const CONTENT = "# Architecture\n\n<script>alert(1)</script>\n\nSafe paragraph about modules.";

type Reply = { status?: number; body?: unknown };
function startServer(opts: { list?: () => Reply | Promise<Reply>; usage?: { agents: number; skills: number } } = {}) {
  const calls: { method: string; path: string; search: string }[] = [];
  const list = opts.list ?? (() => ({ body: [ARCH, API] }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      calls.push({ method, path: decodeURIComponent(u.pathname), search: u.search });
      let r: Reply = { status: 404, body: { error: { code: "not_found", message: "nope" } } };
      if (method === "GET" && u.pathname === `/repos/${REPO}/context`) r = await list();
      else if (method === "GET" && u.pathname === `/repos/${REPO}/context/file`)
        r = { body: { ...ARCH, path: u.searchParams.get("path"), content: CONTENT } };
      else if (method === "GET" && u.pathname === `/repos/${REPO}/context/usage`)
        r = { body: { path: u.searchParams.get("path"), ...(opts.usage ?? { agents: 0, skills: 0 }) } };
      else if (method === "POST" && u.pathname === `/repos/${REPO}/refresh`) r = { body: {} };
      const status = r.status ?? 200;
      return { ok: status < 400, status, statusText: String(status), json: async () => r.body } as Response;
    }),
  );
  return { calls, count: (path: string, method = "GET") => calls.filter((c) => c.path === path && c.method === method).length };
}

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        <ProjectContextView repoId={REPO} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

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

describe("ProjectContextView", () => {
  it("AC-3 a repo that is not cloned shows the not-cloned message with a Resync action", async () => {
    startServer({ list: () => ({ status: 409, body: { error: { code: "repo_not_cloned", message: "boom-409" } } }) });
    renderView();
    expect(await see(() => screen.queryByText(/clon/i))).toBeInTheDocument();
    expect(got(screen.queryByRole("button", { name: /resync/i }))).toBeInTheDocument();
    expect(screen.queryByText("Couldn’t load specs")).toBeNull();
  });

  it("EC-10 (AC-3) Resync on a not-cloned repo posts the refresh request", async () => {
    const srv = startServer({ list: () => ({ status: 409, body: { error: { code: "repo_not_cloned", message: "boom-409" } } }) });
    renderView();
    fireEvent.click(await see(() => screen.queryByRole("button", { name: /resync/i })));
    await waitFor(() => expect(srv.count(`/repos/${REPO}/refresh`, "POST")).toBe(1));
  });

  it("AC-4 selecting a document renders its text as sanitized markdown (raw HTML dropped)", async () => {
    startServer();
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    expect(await see(() => screen.queryByRole("heading", { name: "Architecture" }))).toBeInTheDocument();
    expect(got(screen.queryByText("Safe paragraph about modules."))).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.queryByText(/alert\(1\)/)).toBeNull();
    expect(screen.queryByText(/<script>/)).toBeNull();
  });

  it("AC-5 a selected document shows how many agents and skills use it", async () => {
    startServer({ usage: { agents: 2, skills: 1 } });
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    expect(await see(() => screen.queryByText("Used by 2 agents · 1 skills"))).toBeInTheDocument();
  });

  it("AC-6 the refresh button refetches the document list and the selected document", async () => {
    const srv = startServer();
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    await see(() => screen.queryByRole("heading", { name: "Architecture" }));
    const list0 = srv.count(`/repos/${REPO}/context`);
    const file0 = srv.count(`/repos/${REPO}/context/file`);
    fireEvent.click(got(screen.queryByRole("button", { name: /refresh/i })));
    await waitFor(() => expect(srv.count(`/repos/${REPO}/context`)).toBe(list0 + 1));
    await waitFor(() => expect(srv.count(`/repos/${REPO}/context/file`)).toBe(file0 + 1));
  });

  it("AC-7 shows skeleton rows while the document list is loading (no empty or error state)", async () => {
    startServer({ list: () => new Promise<Reply>(() => {}) });
    const { container } = renderView();
    await waitFor(() => expect(container.querySelectorAll(".skeleton").length).toBeGreaterThan(0));
    expect(screen.queryByText("No spec files yet")).toBeNull();
    expect(screen.queryByText("Couldn’t load specs")).toBeNull();
  });

  it("AC-8 an empty document list shows the empty state", async () => {
    startServer({ list: () => ({ body: [] }) });
    renderView();
    expect(await see(() => screen.queryByText("No spec files yet"))).toBeInTheDocument();
    expect(got(screen.queryByText(/Drop your PRDs/))).toBeInTheDocument();
  });

  it("EC-12 (AC-8) zero documents: empty state, no tree rows, no skeleton, no error", async () => {
    startServer({ list: () => ({ body: [] }) });
    const { container } = renderView();
    await see(() => screen.queryByText("No spec files yet"));
    expect(screen.queryByText("architecture.md")).toBeNull();
    expect(container.querySelectorAll(".skeleton")).toHaveLength(0);
    expect(screen.queryByText("Couldn’t load specs")).toBeNull();
  });

  it("AC-9 an HTTP 5xx on the list shows the load error and Retry repeats the request", async () => {
    let fail = true;
    const srv = startServer({ list: () => (fail ? { status: 500, body: { error: { code: "boom", message: "boom" } } } : { body: [ARCH] }) });
    renderView();
    expect(await see(() => screen.queryByText("Couldn’t load specs"))).toBeInTheDocument();
    const before = srv.count(`/repos/${REPO}/context`);
    fail = false;
    fireEvent.click(got(screen.queryByRole("button", { name: /retry/i })));
    expect(await see(() => screen.queryByText("architecture.md"))).toBeInTheDocument();
    expect(srv.count(`/repos/${REPO}/context`)).toBeGreaterThan(before);
  });

  it("EC-11 (AC-9) a network error shows the load error with Retry and no false 0 token total", async () => {
    startServer({
      list: () => {
        throw new TypeError("network down");
      },
    });
    renderView();
    expect(await see(() => screen.queryByText("Couldn’t load specs"))).toBeInTheDocument();
    expect(got(screen.queryByRole("button", { name: /retry/i }))).toBeInTheDocument();
    expect(screen.queryByText(/≈ 0/)).toBeNull();
  });
});
