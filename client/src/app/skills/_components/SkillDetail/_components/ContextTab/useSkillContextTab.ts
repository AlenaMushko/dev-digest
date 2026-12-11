"use client";

import React from "react";
import { useActiveRepo } from "@/lib/repo-context";
import { useSkillContext, useSetSkillContext } from "@/lib/hooks/context";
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
 * State + actions for the skill Context tab. The repo is the active one, falling back
 * to the first repo (EC-26). Every change writes the whole own-path list through
 * `useSetSkillContext` (optimistic, rolled back on error; the global MutationCache
 * raises the error toast), one write at a time.
 */
export function useSkillContextTab(skillId: string) {
  const { activeRepo, repos, reposLoaded } = useActiveRepo();
  const repo = activeRepo ?? repos[0] ?? null;
  const filesQuery = useContextFiles(repo?.id);
  const contextQuery = useSkillContext(skillId, repo?.id);
  const setContext = useSetSkillContext(skillId);
  const inFlight = React.useRef(false);

  // Every item of a skill's own list is the skill's own attachment; the list helpers
  // treat `skill_id !== null` as inherited-from-skill (an agent notion), so normalize.
  const items = React.useMemo(
    () => (contextQuery.data?.items ?? []).map((item) => ({ ...item, skill_id: null })),
    [contextQuery.data],
  );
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
    /** Paths in the order they serialize into the prompt. */
    serializedPaths: items.map((item) => item.path),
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
