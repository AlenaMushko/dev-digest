/* hooks/onboarding.ts — React Query hooks for the Onboarding Tour
   (/repos/:id/onboarding): read the state (polled while a generation is in
   flight) and request a (re)generation. Errors propagate: the global handler
   surfaces them, and the ApiError carries `code`/`details` (429 cooldown). */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OnboardingGenerateAccepted, OnboardingState } from "@devdigest/shared";
import { queryKeys } from "./keys";
import { isUuid, repoPath } from "../ids";
import { api } from "../api";

export const ONBOARDING_POLL_MS = 2000;

function isInFlight(state: OnboardingState | undefined): boolean {
  const status = state?.latest_generation?.status;
  return status === "queued" || status === "running";
}

/** GET /repos/:id/onboarding; refetches every 2 s while queued/running, never otherwise. */
export function useOnboarding(repoId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.onboarding(repoId),
    queryFn: () => api.get<OnboardingState>(`${repoPath(repoId)}/onboarding`),
    enabled: isUuid(repoId),
    refetchInterval: (query) => (isInFlight(query.state.data) ? ONBOARDING_POLL_MS : false),
  });
}

/** POST /repos/:id/onboarding (202): mark the cache as queued so polling starts at once. */
export function useGenerateOnboarding(repoId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<OnboardingGenerateAccepted>(`${repoPath(repoId)}/onboarding`),
    onSuccess: (accepted) => {
      const key = queryKeys.onboarding(repoId);
      const now = new Date().toISOString();
      qc.setQueryData<OnboardingState>(key, (prev) => ({
        tour: prev?.tour ?? null,
        stale: prev?.stale ?? false,
        cooldown_retry_after_seconds: null,
        latest_generation: {
          generation_id: accepted.generation_id,
          status: "queued",
          error: null,
          requested_at: now,
          started_at: null,
          finished_at: null,
          model: null,
          tokens_in: null,
          tokens_out: null,
          coverage: null,
        },
      }));
      qc.invalidateQueries({ queryKey: key });
    },
  });
}
