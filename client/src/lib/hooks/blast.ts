/* hooks/blast.ts — Blast Radius: symbols in a PR's changed files, their callers,
   endpoints and crons, read from the prebuilt repo-intel index (no LLM, no GitHub
   call). Same endpoint the MCP `get_blast_radius` tool uses. */
"use client";

import { useQuery } from "@tanstack/react-query";
import type { BlastRadius } from "@devdigest/shared";
import { queryKeys } from "./keys";
import { isUuid, repoPath } from "../ids";
import { api } from "../api";

/** GET /repos/:id/pulls/:number/blast-radius. Disabled for a non-uuid repo id or a bad PR number. */
export function useBlastRadius(repoId: string | null | undefined, number: number) {
  return useQuery({
    queryKey: queryKeys.blast(repoId, number),
    queryFn: () => api.get<BlastRadius>(`${repoPath(repoId)}/pulls/${number}/blast-radius`),
    enabled: isUuid(repoId) && Number.isInteger(number) && number > 0,
  });
}
