"use client";

import type { MultiAgentRun } from "@devdigest/shared";

export type AgentColumnsProps = { run: MultiAgentRun; onViewTrace?: (runId: string) => void };

// Stub (T3): real implementation lands in a later task.
export function AgentColumns(_props: AgentColumnsProps): null {
  return null;
}
