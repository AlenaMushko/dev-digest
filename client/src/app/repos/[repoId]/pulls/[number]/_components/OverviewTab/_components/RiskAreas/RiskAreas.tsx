"use client";

import type { BriefFileRef, BriefRisk } from "@devdigest/shared";

export interface RiskAreasProps {
  risks: readonly BriefRisk[];
  repoFullName: string;
  onNavigateRef: (ref: BriefFileRef) => void;
}

export function RiskAreas(_props: RiskAreasProps): null {
  return null;
}
