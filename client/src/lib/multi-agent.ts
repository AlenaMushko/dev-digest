import type { AgentRunEstimate, CostStatus } from "@devdigest/shared";

// Stubs (T3): real implementation lands in T14.

export function estimateTotals(_input: {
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
  throw new Error("NOT_IMPLEMENTED");
}

export function runMode(
  _n: number,
  _l: number,
  _g: number,
): { key: "parallel" | "singleAgent" | "sequential" | null; limit: number } {
  throw new Error("NOT_IMPLEMENTED");
}

export function launchErrorKey(
  _err: unknown,
): "inProgress" | "invalid" | "notFound" | "keyReused" | "rateLimited" | "network" {
  throw new Error("NOT_IMPLEMENTED");
}

export function parseView(_v: string | null): "columns" | "tabs" {
  throw new Error("NOT_IMPLEMENTED");
}
