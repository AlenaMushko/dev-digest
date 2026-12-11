import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ContextAttachment, SetContextAttachmentsInput, SpecFile } from "@devdigest/shared";
import contextMessages from "../../../../../../../messages/en/context.json";
import skillsMessages from "../../../../../../../messages/en/skills.json";
import commonMessages from "../../../../../../../messages/en/common.json";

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
  usePathname: () => "/skills",
  useSearchParams: () => new URLSearchParams(),
}));

import { SkillContextTab } from "./ContextTab";

const MESSAGES = { context: contextMessages, skills: skillsMessages, common: commonMessages };
const SKILL = "33333333-3333-4333-8333-333333333333";
const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REPO1 = { id: R1, full_name: "acme/payments-api", owner: "acme", name: "payments-api" };

const doc = (path: string, tokens: number): SpecFile => ({
  path,
  type: path.split("/")[0] as SpecFile["type"],
  tokens,
  too_large: false,
  excerpt: `Excerpt of ${path}`,
});
const ARCH = doc("docs/architecture.md", 120);
const API = doc("specs/public-api.md", 80);
const LESS = doc("insights/lessons.md", 40);
const DOCS = [ARCH, LESS, API];

const att = (path: string, order = 0): ContextAttachment => ({
  path,
  order,
  origin: "sec-rules",
  skill_id: SKILL,
  status: "included",
  reason: null,
  tokens: DOCS.find((d) => d.path === path)?.tokens ?? null,
});

function startServer(initial: ContextAttachment[] = []) {
  const state = { items: initial, docs: DOCS, hang: false, listStatus: 200, attachStatus: 200 };
  const calls: { method: string; path: string; search: string; body: SetContextAttachmentsInput }[] = [];
  const never = () => new Promise<never>(() => {});
  const err = (status: number) => ({ ok: false, status, statusText: String(status), json: async () => ({ error: { code: "boom", message: "boom" } }) }) as Response;
  const ok = (body: unknown) => ({ ok: true, status: 200, statusText: "OK", json: async () => body }) as Response;
  const listOf = () => ({
    repo_id: R1,
    items: state.items,
    total_tokens: state.items.reduce((n, i) => n + (i.tokens ?? 0), 0),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: decodeURIComponent(u.pathname), search: u.search, body });
      if (method === "GET" && u.pathname === `/repos/${R1}/context`) {
        if (state.hang) return never();
        return state.listStatus === 200 ? ok(state.docs) : err(state.listStatus);
      }
      if (u.pathname === `/skills/${SKILL}/context`) {
        if (method === "GET") {
          if (state.hang) return never();
          return state.attachStatus === 200 ? ok(listOf()) : err(state.attachStatus);
        }
        if (method === "PUT") {
          state.items = (body.paths as string[]).map((p, i) => att(p, i));
          return ok(listOf());
        }
      }
      return err(404);
    }),
  );
  return { state, calls, puts: () => calls.filter((c) => c.method === "PUT") };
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
  return render(<SkillContextTab skillId={SKILL} />, { wrapper });
}

beforeEach(() => {
  shell.activeRepo = REPO1;
  shell.repos = [REPO1];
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

describe("skill ContextTab", () => {
  it("AC-17 shows the titled tab with N attached, the list, keyboard reorder and the Serializes-as block", async () => {
    const srv = startServer([att("docs/architecture.md"), att("specs/public-api.md", 1)]);
    renderTab();
    expect(await see(() => screen.queryByText("Project context to use"))).toBeInTheDocument();
    expect(await see(() => screen.queryByText("2 attached"))).toBeInTheDocument();
    expect(got(screen.queryByRole("checkbox", { name: /lessons\.md/ }))).not.toBeChecked();
    expect(got(screen.queryByText(/Serializes as/))).toBeInTheDocument();
    expect(document.body.textContent).toMatch(
      /## Project context\s*Document: docs\/architecture\.md\s*Document: specs\/public-api\.md/,
    );
    const first = got(screen.queryByRole("checkbox", { name: /architecture\.md/ }));
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["specs/public-api.md", "docs/architecture.md"] });
  });

  it("AC-18 checking a document PUTs the skill attachment and refetches the recomputed list", async () => {
    const srv = startServer();
    renderTab();
    fireEvent.click(await see(() => screen.queryByRole("checkbox", { name: /lessons\.md/ })));
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]!.body).toEqual({ repo_id: R1, paths: ["insights/lessons.md"] });
    expect(srv.puts()[0]!.path).toBe(`/skills/${SKILL}/context`);
    expect(await see(() => screen.queryByText("1 attached"))).toBeInTheDocument();
    const gets = srv.calls.filter((c) => c.method === "GET" && c.path === `/skills/${SKILL}/context`);
    expect(gets.length).toBeGreaterThanOrEqual(2);
  });

  it("AC-19 shows the repo scope hint with the active repo's full name", async () => {
    startServer();
    renderTab();
    expect(
      await see(() => screen.queryByText("Attachments apply only to reviews of pull requests in acme/payments-api.")),
    ).toBeInTheDocument();
  });

  it("AC-20 a workspace without repos shows a link to add a repository and no list", async () => {
    const srv = startServer();
    shell.activeRepo = null;
    shell.repos = [];
    renderTab();
    expect(await see(() => screen.queryByRole("link"))).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(srv.calls.filter((c) => c.path.endsWith("/context"))).toHaveLength(0);
  });

  it("AC-7 shows skeleton rows and the ≈ … placeholder while loading", async () => {
    const srv = startServer();
    srv.state.hang = true;
    const { container } = renderTab();
    await waitFor(() => expect(container.querySelectorAll(".skeleton").length).toBeGreaterThan(0));
    expect(gotAll(screen.queryAllByText("≈ …")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/≈ 0/)).toBeNull();
  });

  it("AC-8 shows the empty state when no documents are discovered", async () => {
    const srv = startServer();
    srv.state.docs = [];
    renderTab();
    expect(await see(() => screen.queryByText("No spec files yet"))).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("AC-9 a failing request shows the load error and Retry repeats it", async () => {
    const srv = startServer();
    srv.state.attachStatus = 500;
    renderTab();
    expect(await see(() => screen.queryByText("Couldn’t load specs"))).toBeInTheDocument();
    const before = srv.calls.filter((c) => c.path === `/skills/${SKILL}/context`).length;
    srv.state.attachStatus = 200;
    fireEvent.click(got(screen.queryByRole("button", { name: /retry/i })));
    expect(await see(() => screen.queryByRole("checkbox", { name: /architecture\.md/ }))).toBeInTheDocument();
    expect(srv.calls.filter((c) => c.path === `/skills/${SKILL}/context`).length).toBeGreaterThan(before);
  });
});
