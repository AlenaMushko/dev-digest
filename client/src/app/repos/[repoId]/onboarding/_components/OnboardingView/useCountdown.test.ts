import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useCountdown } from "./useCountdown";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useCountdown", () => {
  it("is 0 without a deadline", () => {
    const { result } = renderHook(() => useCountdown(null));
    expect(result.current).toBe(0);
  });

  it("is 0 for a deadline in the past", () => {
    const deadline = Date.now() - 1000;
    const { result } = renderHook(() => useCountdown(deadline));
    expect(result.current).toBe(0);
  });

  it("counts down from the deadline, not from a counter, and ends at 0", async () => {
    const deadline = Date.now() + 5000;
    const { result } = renderHook(() => useCountdown(deadline));
    expect(result.current).toBe(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(result.current).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current).toBe(0);
  });

  it("restarts when the deadline changes", async () => {
    const { result, rerender } = renderHook(({ d }) => useCountdown(d), { initialProps: { d: Date.now() + 2000 } });
    expect(result.current).toBe(2);
    rerender({ d: Date.now() + 9000 });
    expect(result.current).toBe(9);
  });

  it("stops ticking after unmount", async () => {
    const deadline = Date.now() + 5000;
    const { unmount } = renderHook(() => useCountdown(deadline));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
