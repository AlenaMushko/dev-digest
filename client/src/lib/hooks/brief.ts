/* hooks/brief.ts — PR risk brief hooks (stubs, Wave 0): bodies throw only when called. */
"use client";

import type { BriefGenerateAccepted, PrBriefState } from "@devdigest/shared";

export const BRIEF_POLL_MS = 2000;

/** GET /pulls/:id/brief; polls while queued/running. */
export function usePrBrief(_prId: string | null | undefined): never {
  throw new Error("NOT_IMPLEMENTED");
}

/** POST /pulls/:id/brief (202). */
export function useGeneratePrBrief(_prId: string | null | undefined): never {
  throw new Error("NOT_IMPLEMENTED");
}

export type { BriefGenerateAccepted, PrBriefState };
