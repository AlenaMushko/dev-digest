import { describe, it, expect } from "vitest";
import type { AgentRunEstimate } from "@devdigest/shared";
import { ApiError } from "./api";
import { estimateTotals, runMode, launchErrorKey, parseView } from "./multi-agent";

const est = (id: string, dur: number | null, cost: number | null): AgentRunEstimate => ({
  agent_id: id,
  provider: "openai",
  model: "gpt-4.1",
  duration_sample_size: dur == null ? 0 : 5,
  avg_duration_ms: dur,
  cost_sample_size: cost == null ? 0 : 5,
  avg_cost_usd: cost,
});

const totals = (agents: AgentRunEstimate[], selected: string[], l = 4, g = 8) =>
  estimateTotals({ agents, selectedIds: selected, concurrencyLimit: l, globalConcurrencyLimit: g });

describe("runMode (mode text key)", () => {
  it("AC-100 N=0 has no mode", () => {
    expect(runMode(0, 4, 8).key).toBeNull();
  });

  it("AC-100 N=1 is singleAgent whatever L and G are", () => {
    expect(runMode(1, 4, 8).key).toBe("singleAgent");
    expect(runMode(1, 2, 2).key).toBe("singleAgent");
    expect(runMode(1, 1, 1).key).toBe("singleAgent");
  });

  it("AC-100 N>=2 with L=1 or G=1 is sequential", () => {
    expect(runMode(3, 1, 8).key).toBe("sequential");
    expect(runMode(3, 4, 1).key).toBe("sequential");
    expect(runMode(2, 1, 1).key).toBe("sequential");
  });

  it("AC-100 N>=2 with min(L,G)>=2 is parallel with limit = min(L,G)", () => {
    expect(runMode(3, 4, 8)).toEqual({ key: "parallel", limit: 4 });
    expect(runMode(2, 8, 3)).toEqual({ key: "parallel", limit: 3 });
    expect(runMode(2, 2, 2)).toEqual({ key: "parallel", limit: 2 });
  });
});

describe("estimateTotals", () => {
  it("AC-24 sums the known avg costs and reports complete when every selected agent has one", () => {
    const r = totals([est("a", 1000, 0.1), est("b", 1000, 0.25)], ["a", "b"]);
    expect(r.cost_usd).toBeCloseTo(0.35, 10);
    expect(r.cost_status).toBe("complete");
    expect(r.cost_known).toBe(2);
  });

  it("AC-24 sums only the known costs and reports partial when one is unknown", () => {
    const r = totals([est("a", 1000, 0.1), est("b", 1000, null), est("c", 1000, 0.2)], ["a", "b", "c"]);
    expect(r.cost_usd).toBeCloseTo(0.3, 10);
    expect(r.cost_status).toBe("partial");
    expect(r.cost_known).toBe(2);
  });

  it("AC-24 never zero-fills: no known cost is null with status unknown", () => {
    const r = totals([est("a", 1000, null), est("b", 1000, null)], ["a", "b"]);
    expect(r.cost_usd).toBeNull();
    expect(r.cost_status).toBe("unknown");
    expect(r.cost_known).toBe(0);
  });

  it("AC-24 ignores agents that are not selected", () => {
    const r = totals([est("a", 1000, 0.1), est("b", 1000, 9)], ["a"]);
    expect(r.cost_usd).toBeCloseTo(0.1, 10);
    expect(r.cost_status).toBe("complete");
  });

  it("AC-133 N <= slots: the duration is the longest agent", () => {
    const r = totals([est("a", 10_000, null), est("b", 40_000, null), est("c", 20_000, null)], ["a", "b", "c"], 4, 8);
    expect(r.duration_ms).toBe(40_000);
    expect(r.duration_status).toBe("known");
  });

  it("AC-133 N > slots: the duration is the makespan on min(L,G) slots", () => {
    const four = [est("a", 10_000, null), est("b", 10_000, null), est("c", 10_000, null), est("d", 10_000, null)];
    expect(totals(four, ["a", "b", "c", "d"], 2, 8).duration_ms).toBe(20_000);
    // the global limit is the smaller one here
    expect(totals(four, ["a", "b", "c", "d"], 8, 2).duration_ms).toBe(20_000);
    // one slot: plain sum
    expect(totals(four, ["a", "b", "c", "d"], 1, 8).duration_ms).toBe(40_000);
    const uneven = [est("a", 30_000, null), est("b", 10_000, null), est("c", 10_000, null), est("d", 10_000, null)];
    expect(totals(uneven, ["a", "b", "c", "d"], 2, 8).duration_ms).toBe(30_000);
  });

  it("AC-133 one unknown duration gives null with status partial", () => {
    const r = totals([est("a", 10_000, null), est("b", null, null)], ["a", "b"]);
    expect(r.duration_ms).toBeNull();
    expect(r.duration_status).toBe("partial");
  });

  it("AC-133 all durations unknown gives null with status unknown", () => {
    const r = totals([est("a", null, null), est("b", null, null)], ["a", "b"]);
    expect(r.duration_ms).toBeNull();
    expect(r.duration_status).toBe("unknown");
  });
});

describe("launchErrorKey", () => {
  it("AC-43 maps 409 multi_agent_run_in_progress to inProgress", () => {
    expect(launchErrorKey(new ApiError("x", 409, "multi_agent_run_in_progress"))).toBe("inProgress");
  });

  it("AC-97 maps 400, 404, 422, 429 and a network failure to their keys", () => {
    expect(launchErrorKey(new ApiError("x", 400, "invalid_multi_agent_request"))).toBe("invalid");
    expect(launchErrorKey(new ApiError("x", 404, "agent_not_found"))).toBe("notFound");
    expect(launchErrorKey(new ApiError("x", 422, "idempotency_key_reused"))).toBe("keyReused");
    expect(launchErrorKey(new ApiError("x", 429))).toBe("rateLimited");
    expect(launchErrorKey(new ApiError("x", 0, "network_error"))).toBe("network");
  });
});

describe("parseView", () => {
  it("AC-160 a missing or invalid view is columns", () => {
    expect(parseView(null)).toBe("columns");
    expect(parseView("")).toBe("columns");
    expect(parseView("grid")).toBe("columns");
  });

  it("AC-54 columns and tabs are kept", () => {
    expect(parseView("tabs")).toBe("tabs");
    expect(parseView("columns")).toBe("columns");
  });
});
