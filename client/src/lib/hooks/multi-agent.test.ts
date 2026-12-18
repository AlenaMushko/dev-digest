import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MultiAgentRun } from "@devdigest/shared";
import { useMultiAgentRun } from "./multi-agent";

const RUN_PATH = "/multi-agent-runs/mr1";

function run(status: MultiAgentRun["status"]): MultiAgentRun {
  return {
    id: "mr1",
    pr_id: "pr1",
    pr_number: 1,
    ran_at: "2026-12-01T10:00:00Z",
    status,
    completed_at: status === "running" ? null : "2026-12-01T10:01:00Z",
    recovered_at: null,
    elapsed_ms: null,
    agent_count: 1,
    concurrency_limit: 4,
    global_concurrency_limit: 8,
    total_cost_usd: null,
    cost_status: "unknown",
    cost_known_count: 0,
    columns: [],
    groups: [],
    ungrouped_finding_ids: [],
  };
}

/** Each GET of the run answers with the next step; the last step repeats. */
type Step = { status?: number; body?: unknown } | "network";
let steps: Step[];
let runGets: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  runGets = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      expect(new URL(url).pathname).toBe(RUN_PATH);
      const step = steps[Math.min(runGets, steps.length - 1)]!;
      runGets += 1;
      if (step === "network") throw new TypeError("fetch failed");
      const status = step.status ?? 200;
      return { ok: status < 400, status, statusText: String(status), json: async () => step.body } as Response;
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: qc }, children);
  return renderHook(() => useMultiAgentRun("mr1"), { wrapper });
}

describe("useMultiAgentRun polling", () => {
  it("AC-62 refetches every 4000 ms while the run is running", async () => {
    steps = [{ body: run("running") }];
    const { result } = mount();
    await vi.waitFor(() => expect(result.current.data?.status).toBe("running"));
    expect(runGets).toBe(1);

    await vi.advanceTimersByTimeAsync(3900);
    expect(runGets).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(runGets).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(runGets).toBe(3);
  });

  it("AC-170 stops refetching once the status is no longer running", async () => {
    steps = [{ body: run("running") }, { body: run("done") }];
    const { result } = mount();
    await vi.waitFor(() => expect(result.current.data?.status).toBe("running"));

    await vi.advanceTimersByTimeAsync(4000);
    await vi.waitFor(() => expect(result.current.data?.status).toBe("done"));
    const settled = runGets;
    expect(settled).toBe(2);

    await vi.advanceTimersByTimeAsync(3 * 4000);
    expect(runGets).toBe(settled);
  });

  it("AC-102 keeps the last data when one refetch fails and tries again 4000 ms later", async () => {
    steps = [{ body: run("running") }, "network", { body: run("done") }];
    const { result } = mount();
    await vi.waitFor(() => expect(result.current.data?.status).toBe("running"));

    await vi.advanceTimersByTimeAsync(4000);
    expect(runGets).toBe(2);
    // the failed refetch did not drop the last good data
    expect(result.current.data?.status).toBe("running");

    await vi.advanceTimersByTimeAsync(3900);
    expect(runGets).toBe(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(runGets).toBe(3);
    await vi.waitFor(() => expect(result.current.data?.status).toBe("done"));
  });

  it("AC-102 a 500 answer during polling also keeps the data and the next attempt", async () => {
    steps = [{ body: run("running") }, { status: 500, body: { error: { code: "boom", message: "x" } } }, { body: run("running") }];
    const { result } = mount();
    await vi.waitFor(() => expect(result.current.data?.status).toBe("running"));

    await vi.advanceTimersByTimeAsync(4000);
    expect(runGets).toBe(2);
    expect(result.current.data?.id).toBe("mr1");
    await vi.advanceTimersByTimeAsync(4000);
    expect(runGets).toBe(3);
  });
});
