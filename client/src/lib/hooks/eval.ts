/* hooks/eval.ts — React Query hooks of the eval pipeline (L06): cases, drafts, runs, history, compare, dashboard. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { api, ApiError } from "../api";
import { queryKeys } from "./keys";

/** Polling cadence of an active run (AC-38). */
const RUN_POLL_MS = 2000;
const isActive = (status: string | undefined) => status === "queued" || status === "running";

export function useEvalCases(agentId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.evalCases(agentId),
    queryFn: () => api.get<EvalCaseListItem[]>(`/agents/${agentId}/eval-cases`),
    enabled: !!agentId,
  });
}

export interface SaveEvalCaseVars {
  agentId: string;
  /** Present → update (PUT /eval-cases/:id); absent → create. */
  caseId?: string;
  input: EvalCaseInputBody;
}
export function useSaveEvalCase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agentId, caseId, input }: SaveEvalCaseVars) =>
      caseId
        ? api.put<EvalCaseSaved>(`/eval-cases/${caseId}`, input)
        : api.post<EvalCaseSaved>(`/agents/${agentId}/eval-cases`, input),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: queryKeys.evalCases(v.agentId) });
      qc.invalidateQueries({ queryKey: queryKeys.evalDashboardAll() });
    },
  });
}

export function useDeleteEvalCase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ caseId }: { agentId: string; caseId: string }) => api.del<void>(`/eval-cases/${caseId}`),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: queryKeys.evalCases(v.agentId) });
      qc.invalidateQueries({ queryKey: queryKeys.evalDashboardAll() });
    },
  });
}

/** Unsaved draft from a finding; always fresh (the finding's state may have changed). */
export function useEvalCaseDraft(findingId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.evalCaseDraft(findingId),
    queryFn: () => api.get<EvalCaseDraft>(`/findings/${findingId}/eval-case-draft`),
    enabled: !!findingId && enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/**
 * Variables: `{ case_id }` for a single-case run, none for all cases. A 409 (a run is
 * already active, EC-12) resolves with that run's id so the UI attaches to it.
 */
export function useStartEvalRun(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars?: { case_id?: string } | void): Promise<EvalRunStartResponse> => {
      try {
        return await api.post<EvalRunStartResponse>(`/agents/${agentId}/eval-runs`, vars ?? {});
      } catch (e) {
        const active = e instanceof ApiError && e.status === 409 ? (e.details as { run_id?: string | null } | undefined)?.run_id : null;
        if (active) return { run_id: active, status: "running" };
        throw e;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.evalRunsAll() });
      qc.invalidateQueries({ queryKey: queryKeys.evalDashboardAll() });
    },
  });
}

/** Polls every 2 s until the run is terminal; stops on unmount (AC-38). Refreshes lists once it ends. */
export function useEvalRun(runId: string | null | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: queryKeys.evalRun(runId),
    queryFn: async () => {
      const run = await api.get<EvalRunDetail>(`/eval-runs/${runId}`);
      if (!isActive(run.status)) {
        qc.invalidateQueries({ queryKey: queryKeys.evalCasesAll() });
        qc.invalidateQueries({ queryKey: queryKeys.evalRunsAll() });
        qc.invalidateQueries({ queryKey: queryKeys.evalDashboardAll() });
      }
      return run;
    },
    enabled: !!runId,
    refetchInterval: (q) => (isActive(q.state.data?.status) ? RUN_POLL_MS : false),
    staleTime: 0,
  });
}

export function useEvalRuns(agentId: string | null | undefined, opts?: { limit?: number; days?: number }) {
  const qs = new URLSearchParams();
  if (opts?.limit) qs.set("limit", String(opts.limit));
  if (opts?.days) qs.set("days", String(opts.days));
  const suffix = qs.size ? `?${qs}` : "";
  return useQuery({
    queryKey: queryKeys.evalRuns(agentId, opts?.limit, opts?.days),
    queryFn: () => api.get<EvalRunSummary[]>(`/agents/${agentId}/eval-runs${suffix}`),
    enabled: !!agentId,
    // an in-flight run must show up and its progress move
    refetchInterval: (q) => (q.state.data?.some((r) => isActive(r.status)) ? RUN_POLL_MS : false),
  });
}

export function useEvalCompare(a: string | null | undefined, b: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.evalCompare(a, b),
    queryFn: () => api.get<EvalCompare>(`/eval-runs/compare?a=${a}&b=${b}`),
    enabled: !!a && !!b,
  });
}

/** `agentId` → single-agent dashboard; omitted → all agents. */
export function useEvalDashboard(agentId?: string | null, opts?: { days?: number }) {
  const qs = new URLSearchParams();
  if (agentId) qs.set("agent_id", agentId);
  if (opts?.days) qs.set("days", String(opts.days));
  return useQuery({
    queryKey: queryKeys.evalDashboard(agentId),
    queryFn: () => api.get<EvalDashboard>(`/eval/dashboard${qs.size ? `?${qs}` : ""}`),
  });
}
