"use client";

import React from "react";
import { useActiveRepo } from "@/lib/repo-context";
import { useAgentContext, useSetAgentContext } from "@/lib/hooks/context";
import { useContextFiles } from "@/lib/hooks/core";
import {
  buildRows,
  countAttached,
  movePath,
  ownPathsOf,
  togglePath,
  type ContextListStatus,
} from "@/components/context-doc-list";

/**
 * State + actions for the agent Context tab. The repo is the active one, falling back
 * to the first repo (EC-26). Every change writes the whole own-path list through
 * `useSetAgentContext` (optimistic, rolled back on error; the global MutationCache
 * raises the error toast), one write at a time.
 */
export function useContextTab(agentId: string) {
  const { activeRepo, repos, reposLoaded } = useActiveRepo();
  const repo = activeRepo ?? repos[0] ?? null;
  const filesQuery = useContextFiles(repo?.id);
  const contextQuery = useAgentContext(agentId, repo?.id);
  const setContext = useSetAgentContext(agentId);
  const inFlight = React.useRef(false);

  const items = contextQuery.data?.items ?? [];
  const docs = filesQuery.data ?? [];
  const rows = buildRows(docs, items);
  const ownPaths = ownPathsOf(items);

  let status: ContextListStatus = "ready";
  if (filesQuery.isError || contextQuery.isError) status = "error";
  else if (!filesQuery.data || !contextQuery.data) status = "loading";

  const write = async (paths: string[]) => {
    if (!repo || inFlight.current) return;
    inFlight.current = true;
    try {
      await setContext.mutateAsync({ repoId: repo.id, paths });
    } catch {
      // Rolled back by the mutation; the global handler shows the toast.
    } finally {
      inFlight.current = false;
    }
  };

  return {
    repo,
    isResolvingRepo: repo === null && !reposLoaded,
    noRepos: repo === null && reposLoaded,
    status,
    rows,
    attachedCount: countAttached(items),
    documentCount: docs.length,
    totalTokens: contextQuery.data?.total_tokens ?? null,
    retry: () => {
      void filesQuery.refetch();
      void contextQuery.refetch();
    },
    handleToggle: (path: string) => write(togglePath(ownPaths, path)),
    handleDetach: (path: string) => write(ownPaths.filter((p) => p !== path)),
    handleMove: (path: string, delta: -1 | 1) => write(movePath(ownPaths, path, ownPaths.indexOf(path) + delta)),
    handleDrop: (path: string, targetPath: string) => write(movePath(ownPaths, path, ownPaths.indexOf(targetPath))),
  };
}
