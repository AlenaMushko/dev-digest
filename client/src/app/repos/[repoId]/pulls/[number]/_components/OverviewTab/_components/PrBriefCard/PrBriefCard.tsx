"use client";

import type { BriefFileRef } from "@devdigest/shared";

export interface PrBriefCardProps {
  prId: string;
  prHeadSha: string | null;
  repoFullName: string;
  onNavigateRef: (ref: BriefFileRef) => void;
}

export function PrBriefCard(_props: PrBriefCardProps): null {
  return null;
}
