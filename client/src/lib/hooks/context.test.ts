import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type { ContextAttachmentList } from "@devdigest/shared";
import { queryKeys } from "./keys";
import { useAgentContext, useSetAgentContext, useSetSkillContext, useContextUsage } from "./context";

const A = "11111111-1111-4111-8111-111111111111";
const R = "22222222-2222-4222-8222-222222222222";
const S = "33333333-3333-4333-8333-333333333333";

const item = (path: string, order: number) => ({
  path, order, origin: "agent", skill_id: null, status: "included", reason: null, tokens: 5,
});

let calls: { method: string; url: string; body: unknown }[];
let putImpl: () => Promise<Response>;

function res(body: unknown, status = 200) {
  return { ok: status < 400, status, statusText: "", json: async () => body } as Response;
}

beforeEach(() => {
  calls = [];
  putImpl = async () => res({ repo_id: R, items: [], total_tokens: 0 });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "PUT") return putImpl();
    // never-resolving refetch keeps the optimistic state observable
    return new Promise<Response>(() => {});
  }));
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

describe("context hooks", () => {
  it("queries stay disabled for non-uuid ids", () => {
    const { wrapper } = setup();
    renderHook(() => useAgentContext("..", R), { wrapper });
    renderHook(() => useContextUsage("not-a-uuid", "a.md"), { wrapper });
    expect(calls).toHaveLength(0);
  });

  it("agent PUT sends repo_id + paths and updates the cache optimistically", async () => {
    const { qc, wrapper } = setup();
    const key = queryKeys.agentContext(A, R);
    qc.setQueryData(key, { repo_id: R, items: [item("a.md", 0), item("b.md", 1)], total_tokens: 10 });
    const { result } = renderHook(() => useSetAgentContext(A), { wrapper });
    act(() => { result.current.mutate({ repoId: R, paths: ["b.md", "a.md", "c.md"] }); });
    await waitFor(() => expect((qc.getQueryData<ContextAttachmentList>(key)?.items ?? []).map((i) => i.path)).toEqual(["b.md", "a.md", "c.md"]));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toContain(`/agents/${A}/context`);
    expect(put.body).toEqual({ repo_id: R, paths: ["b.md", "a.md", "c.md"] });
  });

  it("rolls back on error and only touches the repo captured in the vars", async () => {
    putImpl = async () => res({ error: "boom" }, 500);
    const { qc, wrapper } = setup();
    const key = queryKeys.agentContext(A, R);
    const other = queryKeys.agentContext(A, S);
    const before = { repo_id: R, items: [item("a.md", 0)], total_tokens: 5 };
    qc.setQueryData(key, before);
    qc.setQueryData(other, { repo_id: S, items: [item("z.md", 0)], total_tokens: 1 });
    const { result } = renderHook(() => useSetAgentContext(A), { wrapper });
    await act(async () => { await result.current.mutateAsync({ repoId: R, paths: [] }).catch(() => {}); });
    expect(qc.getQueryData(key)).toEqual(before);
    expect(qc.getQueryData<ContextAttachmentList>(other)?.items).toHaveLength(1);
  });

  it("a skill write invalidates the agent-context prefix", async () => {
    const { qc, wrapper } = setup();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useSetSkillContext(S), { wrapper });
    await act(async () => { await result.current.mutateAsync({ repoId: R, paths: ["a.md"] }); });
    const keys = spy.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(queryKeys.agentContextAll());
    expect(keys).toContainEqual(queryKeys.contextUsageAll());
    expect(keys).toContainEqual(queryKeys.context(R));
    expect(calls.find((c) => c.method === "PUT")!.url).toContain(`/skills/${S}/context`);
  });
});
