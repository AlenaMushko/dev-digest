"use client";

import type { EvalRunSummary } from "@devdigest/shared";

export interface RecentRunsTableProps {
  runs: EvalRunSummary[];
}

/** Stub — implemented in T12. Select two rows → Compare opens `CompareRunsModal`. */
export function RecentRunsTable(_props: RecentRunsTableProps): React.ReactElement | null {
  return null;
}
