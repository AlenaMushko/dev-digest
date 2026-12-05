import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));

import { useReindexRepoIntel } from "./repo-intel";

const REPO = "11111111-1111-4111-8111-111111111111";
const state = (sha: string) => ({ status: "full", filesIndexed: 1, filesSkipped: 0, lastIndexedSha: sha, updatedAt: "t" });

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = vi.spyOn(qc, "invalidateQueries");
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { spy, ...renderHook(() => useReindexRepoIntel(REPO), { wrapper }) };
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue({ status: "accepted" });
});

describe("useReindexRepoIntel", () => {
  it("POSTs resync once, polls until the indexed sha advances, then refetches blast queries", async () => {
    get.mockResolvedValue(state("A"));
    const { result, spy } = setup();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => {
      await result.current.start();
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.isRunning).toBe(true);
    get.mockResolvedValue(state("B")); // the worker finished
    await waitFor(() => expect(result.current.isRunning).toBe(false), { timeout: 5000 });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["blast-radius", REPO] });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a failed resync stops waiting (no endless polling)", async () => {
    get.mockResolvedValue(state("A"));
    post.mockRejectedValue(new Error("boom"));
    const { result } = setup();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => {
      await result.current.start();
    });
    await waitFor(() => expect(result.current.isRunning).toBe(false));
  });
});
