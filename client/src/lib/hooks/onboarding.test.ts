import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));

import { useOnboarding, useGenerateOnboarding } from "./onboarding";

const REPO = "11111111-1111-4111-8111-111111111111";
const state = (status: string | null) => ({
  tour: null,
  stale: false,
  cooldown_retry_after_seconds: null,
  latest_generation: status ? { generation_id: "g1", status, error: null } : null,
});

function wrap() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset();
  post.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("useOnboarding", () => {
  it("polls every 2 s while running and stops at a terminal status", async () => {
    get.mockResolvedValue(state("running"));
    const { wrapper } = wrap();
    renderHook(() => useOnboarding(REPO), { wrapper });
    await tick(0);
    expect(get).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(get).toHaveBeenCalledTimes(2);
    get.mockResolvedValue(state("succeeded"));
    await tick(2000);
    expect(get).toHaveBeenCalledTimes(3);
    await tick(10000);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("does not poll when there is no generation or it failed", async () => {
    get.mockResolvedValue(state("failed"));
    const { wrapper } = wrap();
    renderHook(() => useOnboarding(REPO), { wrapper });
    await tick(10000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("stops polling on unmount", async () => {
    get.mockResolvedValue(state("queued"));
    const { wrapper } = wrap();
    const { unmount } = renderHook(() => useOnboarding(REPO), { wrapper });
    await tick(2000);
    const calls = get.mock.calls.length;
    unmount();
    await tick(10000);
    expect(get).toHaveBeenCalledTimes(calls);
  });
});

describe("useGenerateOnboarding", () => {
  it("seeds a queued generation in the cache on success", async () => {
    post.mockResolvedValue({ generation_id: "g2", status: "queued" });
    get.mockResolvedValue(state("queued"));
    const { qc, wrapper } = wrap();
    const { result } = renderHook(() => useGenerateOnboarding(REPO), { wrapper });
    await act(async () => { await result.current.mutateAsync(); });
    expect(post).toHaveBeenCalledWith(`/repos/${REPO}/onboarding`);
    const cached = qc.getQueryData<ReturnType<typeof state>>(["onboarding", REPO]);
    expect(cached?.latest_generation?.status).toBe("queued");
  });
});
