"use client";

import type { BriefFileRef, BriefFocusItem } from "@devdigest/shared";

export interface ReviewFocusProps {
  items: readonly BriefFocusItem[];
  repoFullName: string;
  onNavigateRef: (ref: BriefFileRef) => void;
}

export function ReviewFocus(_props: ReviewFocusProps): null {
  return null;
}
