/* hooks/eval.ts — React Query hooks of the eval pipeline (L06). Stubs: implemented in T10. */
"use client";

import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import type {
  EvalCaseDraft,
  EvalCaseInputBody,
  EvalCaseListItem,
  EvalCaseSaved,
  EvalCompare,
  EvalDashboard,
  EvalRunDetail,
  EvalRunStartResponse,
  EvalRunSummary,
} from "@devdigest/shared";

const notImplemented = (): never => {
  throw new Error("NOT_IMPLEMENTED");
};

export function useEvalCases(_agentId: string | null | undefined): UseQueryResult<EvalCaseListItem[]> {
  return notImplemented();
}

export interface SaveEvalCaseVars {
  agentId: string;
  /** Present → update (PUT /eval-cases/:id); absent → create. */
  caseId?: string;
  input: EvalCaseInputBody;
}
export function useSaveEvalCase(): UseMutationResult<EvalCaseSaved, Error, SaveEvalCaseVars> {
  return notImplemented();
}

export function useDeleteEvalCase(): UseMutationResult<void, Error, { agentId: string; caseId: string }> {
  return notImplemented();
}

export function useEvalCaseDraft(
  _findingId: string | null | undefined,
  _enabled: boolean,
): UseQueryResult<EvalCaseDraft> {
  return notImplemented();
}

/** Variables: `{ case_id }` for a single-case run, none / `{}` for all cases. */
export function useStartEvalRun(
  _agentId: string,
): UseMutationResult<EvalRunStartResponse, Error, { case_id?: string } | void> {
  return notImplemented();
}

/** Polls every 2 s until the run is terminal; stops on unmount (AC-38). */
export function useEvalRun(_runId: string | null | undefined): UseQueryResult<EvalRunDetail> {
  return notImplemented();
}

export function useEvalRuns(
  _agentId: string | null | undefined,
  _opts?: { limit?: number; days?: number },
): UseQueryResult<EvalRunSummary[]> {
  return notImplemented();
}

export function useEvalCompare(
  _a: string | null | undefined,
  _b: string | null | undefined,
): UseQueryResult<EvalCompare> {
  return notImplemented();
}

/** `agentId` → single-agent dashboard; omitted → all agents. */
export function useEvalDashboard(_agentId?: string | null): UseQueryResult<EvalDashboard> {
  return notImplemented();
}
