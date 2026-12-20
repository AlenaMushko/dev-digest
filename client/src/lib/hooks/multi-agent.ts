/* hooks/multi-agent.ts — React Query hooks for multi-agent runs: estimates,
   the run (polled while running), a PR's run history, finding actions and the
   idempotent launch flow shared by the PR picker and the Configure run page. */
"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentRunEstimates,
  FindingRecord,
  MultiAgentRun,
  MultiAgentRunSummary,
  RepoMultiAgentRunSummary,
} from "@devdigest/shared";
import { ApiError, api } from "../api";
import { launchErrorKey } from "../multi-agent";
import { useToast } from "../toast";
import { queryKeys } from "./keys";

const POLL_MS = 4000;

/** Per-agent estimates from comparable history, plus the configured limits. */
export function useRunEstimates() {
  return useQuery({
    queryKey: queryKeys.runEstimates(),
    queryFn: () => api.get<AgentRunEstimates>("/agents/run-estimates"),
  });
}

/**
 * One multi-agent run. While it is `running` the next fetch is scheduled 4 s
 * after the previous answer (or failure) was rendered, so requests never
 * overlap; a failed refetch keeps the last data and tries again 4 s later.
 */
export function useMultiAgentRun(id: string | null) {
  const query = useQuery({
    queryKey: queryKeys.multiAgentRun(id),
    queryFn: () => api.get<MultiAgentRun>(`/multi-agent-runs/${id}`),
    enabled: !!id,
  });
  const { refetch, dataUpdatedAt, errorUpdatedAt } = query;
  const running = query.data?.status === "running";
  React.useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => void refetch(), POLL_MS);
    return () => clearTimeout(timer);
  }, [running, dataUpdatedAt, errorUpdatedAt, refetch]);
  return query;
}

/** Multi-agent runs of a PR, newest first. */
export function usePrMultiAgentRuns(prId: string | null) {
  return useQuery({
    queryKey: queryKeys.prMultiAgentRuns(prId),
    queryFn: () => api.get<MultiAgentRunSummary[]>(`/pulls/${prId}/multi-agent-runs`),
    enabled: !!prId,
  });
}

/** Newest multi-agent runs across the PRs of a repo (the page opens on the latest). */
export function useRepoMultiAgentRuns(repoId: string | null) {
  return useQuery({
    queryKey: queryKeys.repoMultiAgentRuns(repoId),
    queryFn: () => api.get<RepoMultiAgentRunSummary[]>(`/repos/${repoId}/multi-agent-runs`),
    enabled: !!repoId,
    meta: { inlineError: true },
  });
}

/** Accept / dismiss one finding by its original id; patches the cached run. */
export function useMultiAgentFindingAction(multiRunId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ findingId, action }: { findingId: string; action: "accept" | "dismiss" }) =>
      api.post<{ finding: FindingRecord }>(`/findings/${findingId}/${action}`),
    onSuccess: ({ finding }) => {
      qc.setQueryData<MultiAgentRun>(queryKeys.multiAgentRun(multiRunId), (run) =>
        run
          ? {
              ...run,
              columns: run.columns.map((c) => ({
                ...c,
                findings: c.findings.map((f) => (f.id === finding.id ? { ...f, ...finding } : f)),
              })),
            }
          : run,
      );
    },
  });
}

/**
 * Launch a multi-agent run. A fresh Idempotency-Key per user action; `retry`
 * resends the same request with the same key so a lost response cannot start
 * a second run. Errors are toasted here (the mutation opts out of the global toast).
 */
export function useMultiAgentLaunch(repoId: string, opts: { navigate?: boolean } = {}) {
  const navigate = opts.navigate ?? true;
  const router = useRouter();
  const qc = useQueryClient();
  const t = useTranslations("runs");
  const toast = useToast();
  const last = React.useRef<{ prId: string; agentIds: string[]; key: string } | null>(null);
  const busy = React.useRef(false);
  const [canRetry, setCanRetry] = React.useState(false);

  const mutation = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ prId, agentIds, key }: { prId: string; agentIds: string[]; key: string }) =>
      api.post<MultiAgentRun>(
        `/pulls/${prId}/multi-agent-run`,
        { agent_ids: agentIds },
        { headers: { "Idempotency-Key": key } },
      ),
  });

  const open = React.useCallback(
    (prId: string, runId: string) => {
      if (navigate) router.push(`/repos/${repoId}/multi-agent?pr=${prId}&run=${runId}`);
    },
    [router, repoId, navigate],
  );

  const send = React.useCallback(
    async (req: { prId: string; agentIds: string[]; key: string }): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      last.current = req;
      setCanRetry(false);
      try {
        const run = await mutation.mutateAsync(req);
        last.current = null;
        open(req.prId, run.id);
        return true;
      } catch (err) {
        const key = launchErrorKey(err);
        toast.error(t(`errors.${key}`));
        if (key === "inProgress") {
          const details = err instanceof ApiError ? (err.details as { multi_agent_run_id?: string } | undefined) : undefined;
          if (details?.multi_agent_run_id) open(req.prId, details.multi_agent_run_id);
        }
        if (key === "notFound") void qc.invalidateQueries({ queryKey: queryKeys.agents() });
        setCanRetry(key === "network");
        return false;
      } finally {
        busy.current = false;
      }
    },
    [mutation, open, qc, t, toast],
  );

  return {
    /** Resolves true when the run was created (and navigation started, unless `navigate: false`). */
    launch: (prId: string, agentIds: string[]) =>
      send({ prId, agentIds, key: crypto.randomUUID() }),
    retry: async () => (last.current ? send(last.current) : false),
    canRetry,
    isPending: mutation.isPending,
  };
}
