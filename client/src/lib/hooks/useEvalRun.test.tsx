import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { get: h.get, post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  apiFetch: h.get,
  ApiError: class ApiError extends Error {},
  API_BASE: "http://x",
}));

import { useEvalRun } from "./eval";

/** AC-38: poll a run every 2 s until it is terminal; stop on unmount; stay idle without an id. */

const status = (s: string) => ({ id: "run-1", status: s, cases_done: 1, cases_total: 3, results: [] });
const wrapper = ({ children }: { children: React.ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  h.get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("AC-38 useEvalRun polling", () => {
  it("AC-38 polls every 2 seconds while the run is queued or running, and stops at a terminal status", async () => {
    h.get
      .mockResolvedValueOnce(status("queued"))
      .mockResolvedValueOnce(status("running"))
      .mockResolvedValue(status("succeeded"));
    renderHook(() => useEvalRun("run-1"), { wrapper });
    await advance(10);
    // first fetch on mount, addressed to the run
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(String(h.get.mock.calls[0]![0])).toContain("run-1");
    await advance(1500);
    // not polling faster than 2 s
    expect(h.get).toHaveBeenCalledTimes(1);
    await advance(600);
    // second request after ~2 s
    expect(h.get).toHaveBeenCalledTimes(2);
    await advance(2100);
    // third request returns "succeeded"
    expect(h.get).toHaveBeenCalledTimes(3);
    await advance(10_000);
    // terminal: no further requests
    expect(h.get).toHaveBeenCalledTimes(3);
  });

  it("AC-38 stops polling when the component unmounts", async () => {
    h.get.mockResolvedValue(status("running"));
    const { unmount } = renderHook(() => useEvalRun("run-1"), { wrapper });
    await advance(2100);
    expect(h.get.mock.calls.length).toBeGreaterThanOrEqual(2);
    unmount();
    const before = h.get.mock.calls.length;
    await advance(10_000);
    // unmounted: the count does not move
    expect(h.get).toHaveBeenCalledTimes(before);
  });

  it("AC-38 does nothing without a run id", async () => {
    renderHook(() => useEvalRun(null), { wrapper });
    await advance(5000);
    // no id, no request
    expect(h.get).not.toHaveBeenCalled();
  });

  it("AC-38 also stops at a failed run", async () => {
    h.get.mockResolvedValueOnce(status("running")).mockResolvedValue(status("failed"));
    renderHook(() => useEvalRun("run-1"), { wrapper });
    await advance(2100);
    await advance(5000);
    // running, then failed: exactly two requests
    expect(h.get).toHaveBeenCalledTimes(2);
  });
});
