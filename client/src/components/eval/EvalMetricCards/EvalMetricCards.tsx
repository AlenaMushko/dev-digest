"use client";

import type { EvalDeltaReason, EvalMetricDeltas, EvalRunSummary } from "@devdigest/shared";

export interface EvalMetricCardsProps {
  current: EvalRunSummary | null;
  delta: EvalMetricDeltas | null;
  deltaReason?: EvalDeltaReason | null;
}

/** Stub — implemented in T12. */
export function EvalMetricCards(_props: EvalMetricCardsProps): React.ReactElement | null {
  return null;
}
