"use client";

import type { MultiAgentRun } from "@devdigest/shared";

export type AgentTabsProps = { run: MultiAgentRun; onViewTrace?: (runId: string) => void };

// Stub (T3): real implementation lands in a later task.
export function AgentTabs(_props: AgentTabsProps): null {
  return null;
}
