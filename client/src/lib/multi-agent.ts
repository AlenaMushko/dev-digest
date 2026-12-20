import type { AgentRunEstimate, CostStatus } from "@devdigest/shared";
import { ApiError } from "./api";

/** Most agents one multi-agent run accepts. */
export const MAX_AGENTS = 8;

/** Estimated totals of the selected agents; unknown parts are never zero-filled. */
export function estimateTotals(input: {
  agents: AgentRunEstimate[];
  selectedIds: string[];
  concurrencyLimit: number;
  globalConcurrencyLimit: number;
}): {
  cost_usd: number | null;
  cost_status: CostStatus;
  cost_known: number;
  duration_ms: number | null;
  duration_status: "known" | "partial" | "unknown";
} {
  const byId = new Map(input.agents.map((a) => [a.agent_id, a]));
  const selected = input.selectedIds.flatMap((id) => {
    const a = byId.get(id);
    return a ? [a] : [];
  });

  const costs = selected.map((a) => a.avg_cost_usd).filter((v): v is number => v != null);
  const cost_status: CostStatus =
    costs.length === 0 ? "unknown" : costs.length === selected.length ? "complete" : "partial";
  const cost_usd = costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);

  const durations = selected.map((a) => a.avg_duration_ms);
  const known = durations.filter((v): v is number => v != null);
  if (known.length === 0 || known.length < selected.length) {
    return {
      cost_usd,
      cost_status,
      cost_known: costs.length,
      duration_ms: null,
      duration_status: known.length === 0 ? "unknown" : "partial",
    };
  }
  // Makespan: each agent, in selection order, goes to the slot that frees first.
  const slots = Array.from({ length: Math.max(1, Math.min(input.concurrencyLimit, input.globalConcurrencyLimit)) }, () => 0);
  for (const d of known) {
    const i = slots.indexOf(Math.min(...slots));
    slots[i] = slots[i]! + d;
  }
  return {
    cost_usd,
    cost_status,
    cost_known: costs.length,
    duration_ms: Math.max(...slots),
    duration_status: "known",
  };
}

/** Mode text key for N selected agents and the limits L, G (AC-100). */
export function runMode(
  n: number,
  l: number,
  g: number,
): { key: "parallel" | "singleAgent" | "sequential" | null; limit: number } {
  const limit = Math.min(l, g);
  if (n <= 0) return { key: null, limit };
  if (n === 1) return { key: "singleAgent", limit };
  return { key: limit <= 1 ? "sequential" : "parallel", limit };
}

/** `runs.errors.*` key for a failed launch. */
export function launchErrorKey(
  err: unknown,
): "inProgress" | "invalid" | "notFound" | "keyReused" | "rateLimited" | "network" {
  if (!(err instanceof ApiError) || err.status === 0) return "network";
  switch (err.status) {
    case 409:
      return "inProgress";
    case 400:
      return "invalid";
    case 404:
      return "notFound";
    case 422:
      return "keyReused";
    case 429:
      return "rateLimited";
    default:
      return "network";
  }
}

export function parseView(v: string | null): "columns" | "tabs" {
  return v === "tabs" ? "tabs" : "columns";
}
