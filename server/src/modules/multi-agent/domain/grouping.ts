import type { AgentColumnStatus, FindingGroup, FindingRecord } from '@devdigest/shared';

/** Deterministic grouping of findings across agents. NOT_IMPLEMENTED (T6). */
export function groupFindings(_input: {
  runs: {
    run_id: string;
    agent_id: string | null;
    agent_name: string | null;
    status: AgentColumnStatus;
    findings: FindingRecord[];
  }[];
}): { groups: FindingGroup[]; ungrouped_finding_ids: string[] } {
  throw new Error('NOT_IMPLEMENTED');
}

export function normalizePath(_p: string): string | null {
  throw new Error('NOT_IMPLEMENTED');
}

export function titleTokens(_t: string): Set<string> {
  throw new Error('NOT_IMPLEMENTED');
}

export function titleSimilarity(_a: string, _b: string): number | null {
  throw new Error('NOT_IMPLEMENTED');
}
