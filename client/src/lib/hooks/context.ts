/* hooks/context.ts — project-context hooks (F002): document preview, "Used by"
   counts and the agent / skill attachment lists. Whole-list PUT per owner. */
"use client";

import { useQuery, useMutation, useQueryClient, type QueryClient, type UseMutationResult } from "@tanstack/react-query";
import { queryKeys } from "./keys";
import { isUuid, repoPath } from "../ids";
import { api } from "../api";
import type { SpecFile, ContextUsage, ContextAttachmentList, ContextAttachment } from "@devdigest/shared";

export interface SaveContextDocumentVars {
  path: string;
  content: string;
  expectedHash: string;
}

export interface SetContextVars {
  repoId: string;
  paths: string[];
}

const encodePathParam = (path: string) => encodeURIComponent(path);

/** One document of the repo, with its full `content`. */
export function useContextDocument(repoId: string | null | undefined, path: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.contextDoc(repoId, path),
    queryFn: () => api.get<SpecFile>(`${repoPath(repoId)}/context/file?path=${encodePathParam(path!)}`),
    enabled: isUuid(repoId) && !!path,
  });
}

/** Save one document of the repo. Errors are shown inline by the caller (no global toast, no retry). */
export function useSaveContextDocument(repoId: string): UseMutationResult<SpecFile, Error, SaveContextDocumentVars> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, content, expectedHash }: SaveContextDocumentVars) =>
      api.put<SpecFile>(`${repoPath(repoId)}/context/file`, { path, content, expected_hash: expectedHash }),
    meta: { inlineError: true },
    onSuccess: (doc, { path }) => {
      qc.setQueryData(queryKeys.contextDoc(repoId, path), doc);
      qc.invalidateQueries({ queryKey: queryKeys.context(repoId) });
      qc.invalidateQueries({ queryKey: queryKeys.contextUsage(repoId, path) });
      qc.invalidateQueries({ queryKey: queryKeys.agentContextAll() });
      qc.invalidateQueries({ queryKey: queryKeys.skillContextAll() });
    },
  });
}

/** How many agents / skills attach `path` in this repo. */
export function useContextUsage(repoId: string | null | undefined, path: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.contextUsage(repoId, path),
    queryFn: () => api.get<ContextUsage>(`${repoPath(repoId)}/context/usage?path=${encodePathParam(path!)}`),
    enabled: isUuid(repoId) && !!path,
  });
}

/** The agent's effective context (own + inherited from skills) for one repo. */
export function useAgentContext(agentId: string | null | undefined, repoId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentContext(agentId, repoId),
    queryFn: () =>
      api.get<ContextAttachmentList>(
        `/agents/${encodeURIComponent(agentId!)}/context?repo_id=${encodeURIComponent(repoId!)}`,
      ),
    enabled: isUuid(agentId) && isUuid(repoId),
  });
}

/** The skill's own attachments for one repo. */
export function useSkillContext(skillId: string | null | undefined, repoId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.skillContext(skillId, repoId),
    queryFn: () =>
      api.get<ContextAttachmentList>(
        `/skills/${encodeURIComponent(skillId!)}/context?repo_id=${encodeURIComponent(repoId!)}`,
      ),
    enabled: isUuid(skillId) && isUuid(repoId),
  });
}

/** Reorder / add / remove cached items to match `paths`; a new path gets a pending row. */
function applyPaths(list: ContextAttachmentList | undefined, repoId: string, paths: string[], origin: string) {
  const known = new Map((list?.items ?? []).map((item) => [item.path, item]));
  const items: ContextAttachment[] = paths.map((path, order) => {
    const existing = known.get(path);
    if (existing) return { ...existing, order };
    return { path, order, origin, skill_id: null, status: "included", reason: null, tokens: null };
  });
  return { repo_id: repoId, items, total_tokens: list?.total_tokens ?? 0 };
}

interface OwnerConfig {
  base: string;
  origin: string;
  key: (repoId: string) => readonly unknown[];
  skillOwner: boolean;
}

function useSetContext(agentOrSkillId: string, cfg: OwnerConfig) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ repoId, paths }: SetContextVars) =>
      api.put<ContextAttachmentList>(`${cfg.base}/${encodeURIComponent(agentOrSkillId)}/context`, {
        repo_id: repoId,
        paths,
      }),
    // The repoId in the vars (not the currently active repo) decides which cache entry changes.
    onMutate: async ({ repoId, paths }) => {
      const key = cfg.key(repoId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<ContextAttachmentList>(key);
      qc.setQueryData<ContextAttachmentList>(key, applyPaths(previous, repoId, paths, cfg.origin));
      return { previous, key };
    },
    onError: (_e, _vars, ctx) => {
      if (ctx) qc.setQueryData(ctx.key, ctx.previous);
    },
    onSettled: (_d, _e, { repoId }) => invalidateAfterWrite(qc, cfg, repoId),
  });
}

function invalidateAfterWrite(qc: QueryClient, cfg: OwnerConfig, repoId: string) {
  qc.invalidateQueries({ queryKey: cfg.key(repoId) });
  qc.invalidateQueries({ queryKey: queryKeys.context(repoId) });
  qc.invalidateQueries({ queryKey: queryKeys.contextUsageAll() });
  // A skill's list feeds every agent that uses it (AC-18).
  if (cfg.skillOwner) qc.invalidateQueries({ queryKey: queryKeys.agentContextAll() });
}

/** Replace the agent's own attached documents (array order = order). */
export function useSetAgentContext(agentId: string) {
  return useSetContext(agentId, {
    base: "/agents",
    origin: "agent",
    key: (repoId) => queryKeys.agentContext(agentId, repoId),
    skillOwner: false,
  });
}

/** Replace the skill's attached documents (array order = order). */
export function useSetSkillContext(skillId: string) {
  return useSetContext(skillId, {
    base: "/skills",
    origin: "skill",
    key: (repoId) => queryKeys.skillContext(skillId, repoId),
    skillOwner: true,
  });
}
