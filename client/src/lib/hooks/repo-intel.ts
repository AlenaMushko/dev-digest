/* hooks/repo-intel.ts — React Query hooks for the repo-intel (T3) index state.
   Mirrors hooks/context.ts (useIndexStatus/useReindex) but targets the
   repo-intel facade's HTTP surface:
     GET  /repos/:id/index-state  → RepoIntelState
     POST /repos/:id/resync       → fetch latest from origin + incremental
                                     reindex (202). NOT a destructive re-clone. */
"use client";

import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "./keys";
import { isUuid, repoPath } from "../ids";
import { api } from "../api";

/** Subset of the server's IndexState the badge + completion-poll need (kept
    local — not in @devdigest/shared, since repo-intel types live server-side). */
export interface RepoIntelState {
  status: "full" | "partial" | "degraded" | "failed";
  filesIndexed: number;
  filesSkipped: number;
  /** Advances when a resync writes a new index row → the UI's completion signal. */
  lastIndexedSha: string;
  updatedAt: string;
  degraded?: boolean;
  degradedReason?: string;
  reason?: string;
}

/** GET /repos/:id/index-state → current repo-intel index state.
    While `poll` is true, refetch on an interval so a running resync's result
    becomes visible. The caller (ProjectContextView) owns when to stop polling
    (the status enum is terminal-only, so completion is detected by watching
    `lastIndexedSha`/`updatedAt` advance, not by status). */
export function useRepoIntelStatus(repoId: string | null | undefined, poll = false) {
  return useQuery({
    queryKey: queryKeys.repoIntelState(repoId),
    queryFn: () => api.get<RepoIntelState>(`${repoPath(repoId)}/index-state`),
    enabled: isUuid(repoId),
    refetchInterval: poll ? 1500 : false,
  });
}

/** POST /repos/:id/resync → fetch latest + incremental reindex (resync, not re-clone). */
export function useResyncRepoIntel(repoId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ status: string }>(`${repoPath(repoId)}/resync`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.repoIntelState(repoId) });
    },
  });
}

/** Give up waiting for a re-index after this long (the job may never run, e.g. no handler). */
export const REINDEX_WAIT_MS = 3 * 60 * 1000;

/**
 * Manual re-index: POST resync, then poll index-state until `lastIndexedSha`/`updatedAt`
 * advances (the completion signal), then refetch every blast-radius query of the repo.
 * Never automatic — the caller decides when to start.
 */
export function useReindexRepoIntel(repoId: string | null | undefined) {
  const qc = useQueryClient();
  const [baseline, setBaseline] = useState<{ sha: string; at: string } | null>(null);
  const resync = useResyncRepoIntel(repoId);
  const status = useRepoIntelStatus(repoId, baseline !== null);
  const { refetch } = status;

  useEffect(() => {
    const cur = status.data;
    if (!baseline || !cur) return;
    if (cur.lastIndexedSha !== baseline.sha || cur.updatedAt !== baseline.at) {
      setBaseline(null);
      qc.invalidateQueries({ queryKey: queryKeys.blastByRepo(repoId) });
    }
  }, [baseline, status.data, qc, repoId]);

  useEffect(() => {
    if (!baseline) return;
    const id = setTimeout(() => setBaseline(null), REINDEX_WAIT_MS);
    return () => clearTimeout(id);
  }, [baseline]);

  const start = useCallback(async () => {
    const cur = status.data ?? (await refetch()).data;
    setBaseline({ sha: cur?.lastIndexedSha ?? "", at: cur?.updatedAt ?? "" });
    resync.mutate(undefined, { onError: () => setBaseline(null) });
  }, [status.data, refetch, resync]);

  return { start, isRunning: baseline !== null || resync.isPending };
}
