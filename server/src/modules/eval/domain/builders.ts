import type {
  EvalAlert,
  EvalCaseDraft,
  EvalCompare,
  EvalDashboardAgent,
  EvalDeltaReason,
  EvalRunDetail,
  EvalRunSummary,
  Severity,
  FindingCategory,
} from '@devdigest/shared';

/** Pure builders: draft (T6), comparability / compare / dashboard / alert (T8). Stubs. */

/** Run summary as the domain sees it: the API shape plus the FULL hashes (never exposed). */
export interface RunSummaryRecord extends EvalRunSummary {
  dataset_hash: string;
  config_hash: string;
}
export interface RunDetailRecord extends EvalRunDetail {
  dataset_hash: string;
  config_hash: string;
}

export interface DraftSource {
  finding: {
    id: string;
    title: string;
    file: string;
    start_line: number;
    end_line: number;
    severity: Severity;
    category: FindingCategory;
    accepted_at: string | null;
    dismissed_at: string | null;
  };
  review: { agent_id: string | null; head_sha: string | null };
  /** `pr_files.patch` of the finding's file only. */
  patch: string;
  pr: { title: string | null; body: string | null; files_head_sha: string | null };
  /** Names already used by the agent's cases (slug collision, AC-10). */
  takenNames: Set<string>;
  existingCaseId: string | null;
}

export function buildDraft(_ctx: DraftSource): EvalCaseDraft {
  throw new Error('NOT_IMPLEMENTED');
}

export function slugifyName(_title: string, _taken: Set<string>): string {
  throw new Error('NOT_IMPLEMENTED');
}

export function isComparable(
  _a: RunSummaryRecord,
  _b: RunSummaryRecord | null | undefined,
): { ok: true } | { ok: false; reason?: EvalDeltaReason } {
  throw new Error('NOT_IMPLEMENTED');
}

/** Throws an `AppError` with code `different_agents` (422) for runs of two agents. */
export function buildCompare(_a: RunDetailRecord, _b: RunDetailRecord): EvalCompare {
  throw new Error('NOT_IMPLEMENTED');
}

/** `runs` of ONE agent in any order; picks succeeded `scope='all'` runs itself (AC-50). */
export function buildDashboard(
  _runs: RunSummaryRecord[],
  _agent: { id: string; name: string; cases_total: number },
): EvalDashboardAgent {
  throw new Error('NOT_IMPLEMENTED');
}

export function computeAlert(_latest: RunSummaryRecord, _prev: RunSummaryRecord): EvalAlert | null {
  throw new Error('NOT_IMPLEMENTED');
}
