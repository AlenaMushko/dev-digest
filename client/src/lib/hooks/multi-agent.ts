import type {
  AgentRunEstimates,
  MultiAgentRun,
  MultiAgentRunSummary,
} from "@devdigest/shared";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

// Stubs (T3): real implementation lands in T14.

export function useRunEstimates(): UseQueryResult<AgentRunEstimates> {
  throw new Error("NOT_IMPLEMENTED");
}

export function useMultiAgentRun(_id: string | null): UseQueryResult<MultiAgentRun> {
  throw new Error("NOT_IMPLEMENTED");
}

export function usePrMultiAgentRuns(
  _prId: string | null,
): UseQueryResult<MultiAgentRunSummary[]> {
  throw new Error("NOT_IMPLEMENTED");
}

export function useMultiAgentFindingAction(
  _multiRunId: string | null,
): UseMutationResult<unknown, Error, { findingId: string; action: "accept" | "dismiss" }> {
  throw new Error("NOT_IMPLEMENTED");
}

export function useMultiAgentLaunch(_repoId: string): {
  launch(prId: string, agentIds: string[]): Promise<void>;
  retry(): Promise<void>;
  canRetry: boolean;
  isPending: boolean;
} {
  throw new Error("NOT_IMPLEMENTED");
}
