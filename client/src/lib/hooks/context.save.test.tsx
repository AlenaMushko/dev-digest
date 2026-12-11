import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SpecFile } from "@devdigest/shared";
import { queryKeys } from "./keys";
import { useSaveContextDocument } from "./context";

const REPO = "22222222-2222-4222-8222-222222222222";
const PATH = "docs/architecture.md";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const SAVED: SpecFile = {
  path: PATH,
  type: "docs",
  tokens: 7,
  too_large: false,
  excerpt: "new",
  content: "# New\n",
  content_hash: HASH_B,
};

let calls: { method: string; path: string; body: unknown }[];
let putReply: { status: number; body: unknown };

beforeEach(() => {
  calls = [];
  putReply = { status: 200, body: SAVED };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? "GET",
        path: decodeURIComponent(new URL(url).pathname),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return { ok: putReply.status < 400, status: putReply.status, statusText: "", json: async () => putReply.body } as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, invalidate, ...renderHook(() => useSaveContextDocument(REPO), { wrapper }) };
}

describe("useSaveContextDocument", () => {
  it("AC-9 PUTs /repos/:id/context/file with path, content and expected_hash", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.mutateAsync({ path: PATH, content: "# New\n", expectedHash: HASH_A });
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.path).toBe(`/repos/${REPO}/context/file`);
    expect(calls[0]?.body).toEqual({ path: PATH, content: "# New\n", expected_hash: HASH_A });
  });

  it("AC-11 on success writes the response into the contextDoc cache and invalidates the four key families", async () => {
    const { result, qc, invalidate } = setup();
    await act(async () => {
      await result.current.mutateAsync({ path: PATH, content: "# New\n", expectedHash: HASH_A });
    });
    expect(qc.getQueryData(queryKeys.contextDoc(REPO, PATH))).toEqual(SAVED);
    const keys = invalidate.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey);
    expect(keys).toContainEqual(queryKeys.context(REPO));
    expect(keys).toContainEqual(queryKeys.contextUsage(REPO, PATH));
    expect(keys).toContainEqual(queryKeys.agentContextAll());
    expect(keys).toContainEqual(queryKeys.skillContextAll());
  });

  it("AC-11 on failure leaves the cache untouched and invalidates nothing", async () => {
    putReply = { status: 409, body: { error: { code: "context_doc_conflict", message: "x" } } };
    const { result, qc, invalidate } = setup();
    await act(async () => {
      await result.current.mutateAsync({ path: PATH, content: "c", expectedHash: HASH_A }).catch(() => {});
    });
    expect(qc.getQueryData(queryKeys.contextDoc(REPO, PATH))).toBeUndefined();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("AC-14 the save mutation is marked meta.inlineError so the global mutation toast skips it", async () => {
    putReply = { status: 500, body: { error: { code: "context_doc_write_failed", message: "x" } } };
    const { result, qc } = setup();
    await act(async () => {
      await result.current.mutateAsync({ path: PATH, content: "c", expectedHash: HASH_A }).catch(() => {});
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    const mutation = qc.getMutationCache().getAll()[0];
    expect(mutation?.meta).toEqual({ inlineError: true });
  });
});
