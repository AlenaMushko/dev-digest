/* hooks/ci.ts — Export-to-CI hooks: agent CI overview, wizard preflight / preview / export / ZIP,
   "Update CI config", the visibility-aware sync and the CI Runs list (keyset pagination). */
"use client";

import React from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentCiOverview,
  CiExport,
  CiExportInputBody,
  CiExportPreview,
  CiPreflight,
  CiRun,
  CiSyncStatus,
  CiUpdateResult,
} from "@devdigest/shared";
import { api } from "../api";
import { queryKeys } from "./keys";

/** Triggers are ALWAYS sent explicitly (AC-22); this is only the value used when a caller omits them. */
export const DEFAULT_CI_TRIGGERS = ["opened", "synchronize"] as const;
/** Sync cadence while a CI view is visible (AC-83, NFR-3). */
export const CI_SYNC_INTERVAL_MS = 60_000;
/** The server returns 50 runs per page; a shorter page is the last one. */
const CI_RUNS_PAGE_SIZE = 50;

const withTriggers = (input: CiExportInputBody): CiExportInputBody => ({
  ...input,
  triggers: input.triggers ?? [...DEFAULT_CI_TRIGGERS],
});

/** `GET /agents/:id/ci` — installations + this agent's CI runs. */
export function useAgentCi(agentId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentCi(agentId),
    queryFn: () => api.get<AgentCiOverview>(`/agents/${agentId}/ci`),
    enabled: !!agentId,
  });
}

/** `POST /agents/:id/ci/preflight` for the chosen repository (reads only, no side effects). */
export function useCiPreflight(agentId: string | null | undefined, input: CiExportInputBody | null) {
  return useQuery({
    queryKey: queryKeys.ciPreflight(agentId, input?.repo),
    queryFn: () => api.post<CiPreflight>(`/agents/${agentId}/ci/preflight`, withTriggers(input!)),
    enabled: !!agentId && !!input,
    staleTime: 0,
  });
}

/** `POST /agents/:id/export-ci/preview` — re-requested whenever triggers / post-as / base change. */
export function useCiPreview(agentId: string | null | undefined, input: CiExportInputBody | null) {
  const body = input ? withTriggers(input) : null;
  return useQuery({
    queryKey: queryKeys.ciPreview(agentId, body?.repo, body?.triggers ?? [], body?.post_as, body?.base),
    queryFn: () => api.post<CiExportPreview>(`/agents/${agentId}/export-ci/preview`, body),
    enabled: !!agentId && !!body,
    staleTime: 0,
  });
}

/** `POST /agents/:id/export-ci` — PR install. */
export function useCiExport(agentId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CiExportInputBody) => api.post<CiExport>(`/agents/${agentId}/export-ci`, withTriggers(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agentCi(agentId) }),
  });
}

/** `POST /agents/:id/export-ci/zip` — resolves to the ZIP blob. */
export function useCiExportZip(agentId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CiExportInputBody) => api.postBlob(`/agents/${agentId}/export-ci/zip`, withTriggers(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agentCi(agentId) }),
  });
}

/** `POST /agents/:id/ci/update` — "Update CI config" (stored options, one result per repository). */
export function useCiUpdate(agentId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<CiUpdateResult>(`/agents/${agentId}/ci/update`),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agentCi(agentId) }),
  });
}

/**
 * Sync status + `POST /ci/sync`. While the page is visible a sync is requested every 60 s, never
 * while its own previous request is still pending (AC-83). Hidden tabs do not poll. When a sync finishes, the CI
 * views refetch so new runs appear.
 */
export function useCiSync() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: queryKeys.ciSync(),
    queryFn: () => api.get<CiSyncStatus>("/ci/sync"),
    // A background sync is running: poll its status until it settles.
    refetchInterval: (q) => (q.state.data?.status === "in_progress" ? 2_000 : false),
  });
  const sync = useMutation({
    mutationFn: () => api.post<CiSyncStatus>("/ci/sync"),
    onSuccess: (data) => qc.setQueryData(queryKeys.ciSync(), data),
  });

  const busy = React.useRef(false);
  // The server runs one sync per workspace and answers `in_progress` to a second request (AC-80),
  // so the client only has to avoid overlapping ITS OWN request.
  busy.current = sync.isPending;
  const { mutate } = sync;
  React.useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible" && !busy.current) mutate();
    };
    const id = setInterval(tick, CI_SYNC_INTERVAL_MS);
    return () => clearInterval(id);
  }, [mutate]);

  // in_progress → settled: pull the new runs / installation statuses.
  const wasRunning = React.useRef(false);
  const running = status.data?.status === "in_progress";
  React.useEffect(() => {
    if (wasRunning.current && !running) {
      qc.invalidateQueries({ queryKey: queryKeys.ciRuns() });
      qc.invalidateQueries({ queryKey: ["agent-ci"] });
    }
    wasRunning.current = running;
  }, [running, qc]);

  return { status, sync };
}

/** `GET /ci/runs` — newest first, keyset pagination via `before=<ran_at>|<id>` (D8). */
export function useCiRuns() {
  const q = useInfiniteQuery({
    queryKey: queryKeys.ciRuns(),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get<CiRun[]>(`/ci/runs${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => {
      const tail = last[last.length - 1];
      return last.length >= CI_RUNS_PAGE_SIZE && tail?.ran_at ? `${tail.ran_at}|${tail.id}` : undefined;
    },
  });
  const data = React.useMemo(() => q.data?.pages.flat(), [q.data]);
  return { ...q, data };
}
