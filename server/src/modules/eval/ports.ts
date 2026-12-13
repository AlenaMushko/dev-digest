import type {
  EvalAgentConfig,
  EvalCase,
  EvalCaseInput,
  EvalCaseListItem,
  EvalRunResult,
  EvalRunScope,
  EvalRunStatus,
  LLMProvider,
  Severity,
  FindingCategory,
} from '@devdigest/shared';
import type { SnapshotCase } from './domain/hashes.js';
import type { RunDetailRecord, RunSummaryRecord } from './domain/builders.js';

/**
 * Ports the eval module depends on (onion): implemented by adapters in
 * `repository.ts` / `wiring.ts`, faked in tests. No behaviour here.
 */

export interface EvalAgentSource {
  id: string;
  name: string;
  version: number;
  provider: string;
  model: string;
  system_prompt: string;
  output_schema: unknown | null;
  strategy: 'auto' | 'single-pass' | 'map-reduce';
}

/** Agents + skills, read through the container (arch review F1). */
export interface EvalAgentReader {
  /** `null` when the agent does not exist in the workspace. */
  getAgent(workspaceId: string, agentId: string): Promise<EvalAgentSource | null>;
  /** Enabled skills in link order, full content (as `loadPromptSkills`). */
  loadPromptSkills(agentId: string): Promise<{ name: string; version: number; body: string }[]>;
}

export interface FindingContext {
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
  /** `pr_files.patch` of the finding's file; `null` for binary / too large. */
  patch: string | null;
  pr: { title: string | null; body: string | null; files_head_sha: string | null };
}

export interface EvalFindingReader {
  /** `null` for an unknown or foreign-workspace finding. */
  getFindingContext(workspaceId: string, findingId: string): Promise<FindingContext | null>;
}

export type NewCaseRow = Omit<EvalCase, 'id' | 'owner_kind' | 'owner_id' | 'created_at' | 'updated_at'>;

/** Every method is workspace-scoped. `insert` / `update` throw a unique violation (cause chain) on a duplicate name. */
export interface EvalCaseStore {
  listByAgent(workspaceId: string, agentId: string): Promise<EvalCase[]>;
  get(workspaceId: string, caseId: string): Promise<EvalCase | null>;
  findBySourceFinding(workspaceId: string, agentId: string, findingId: string): Promise<EvalCase | null>;
  insert(workspaceId: string, agentId: string, row: NewCaseRow): Promise<EvalCase>;
  update(workspaceId: string, caseId: string, row: NewCaseRow): Promise<EvalCase | null>;
  remove(workspaceId: string, caseId: string): Promise<boolean>;
}

/** Evals-tab list: cases with the result of the latest run that included each (AC-36). */
export interface EvalCaseListing {
  listWithLastResult(workspaceId: string, agentId: string): Promise<EvalCaseListItem[]>;
}

export interface NewRunRecord {
  workspaceId: string;
  agentId: string;
  scope: EvalRunScope;
  provider: string;
  model: string;
  agentVersion: number;
  datasetHash: string;
  configHash: string;
  agentConfig: EvalAgentConfig;
  casesSnapshot: SnapshotCase[];
  casesTotal: number;
}

/** What the executor may read: the frozen snapshot only, never live cases. */
export interface ExecutionRun {
  id: string;
  workspaceId: string;
  agentId: string;
  scope: EvalRunScope;
  agentConfig: EvalAgentConfig;
  casesSnapshot: SnapshotCase[];
}

export interface FinishRun {
  status: Extract<EvalRunStatus, 'succeeded' | 'failed'>;
  error: string | null;
  recall: number | null;
  precision: number | null;
  grounding_pass_rate: number | null;
  invalid_citations: number;
  tp: number;
  fp: number;
  fn: number;
  cases_passed: number;
  errored_cases: number;
  cost_usd: number | null;
  tokens_in: number;
  tokens_out: number;
  duration_ms: number;
  finished_at: Date;
}

export interface EvalRunStore {
  /** Atomic insert; a second active run of the agent throws a unique violation (AC-19). */
  insertRun(rec: NewRunRecord): Promise<{ id: string; status: 'queued' }>;
  findActiveRun(workspaceId: string, agentId: string): Promise<{ id: string } | null>;
  getRunForExecution(runId: string): Promise<ExecutionRun | null>;
  markRunning(runId: string, at: Date): Promise<boolean>;
  saveResult(runId: string, result: EvalRunResult): Promise<void>;
  finishRun(runId: string, f: FinishRun): Promise<void>;
  /** Marks queued|running runs `failed` / `interrupted`; returns the count (AC-22). */
  reapInterrupted(at: Date): Promise<number>;
}

/** Resolves the provider for a frozen config (R-8). */
export interface LlmPort {
  resolve(cfg: { provider: string; model: string }): Promise<LLMProvider>;
}

export interface RunExecutor {
  run(runId: string): Promise<void>;
}

/** Read side for history / compare / dashboard (T8). Scalar summaries only except `getRunDetail` (AC-51). */
export interface EvalReadModel {
  /** Full run incl. snapshot config and per-case results; `null` for unknown / foreign ids. */
  getRunDetail(workspaceId: string, runId: string): Promise<RunDetailRecord | null>;
  /** `scope='all'` runs of one agent, newest first. */
  listRuns(
    workspaceId: string,
    agentId: string,
    opts: { limit: number; days?: number },
  ): Promise<RunSummaryRecord[]>;
  /** Number of cases per agent id (for the "(N)" on run buttons). */
  caseCounts(workspaceId: string, agentIds: string[]): Promise<Map<string, number>>;
  listAgents(workspaceId: string): Promise<{ id: string; name: string; model: string }[]>;
}

export type { EvalCaseInput };
