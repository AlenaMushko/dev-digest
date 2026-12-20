import type { FindingRecord, MultiAgentRunStatus } from '@devdigest/shared';

/** What the module needs from an agent; the composition root supplies the full row type. */
export interface AgentRef {
  id: string;
  provider: string;
  model: string;
}

/** A persisted multi_agent_runs row, as the store returns it. */
export interface StoredMultiRun {
  id: string;
  workspaceId: string;
  prId: string;
  status: MultiAgentRunStatus;
  agentCount: number;
  concurrencyLimit: number;
  idempotencyKey: string | null;
  requestHash: string | null;
  createdAt: Date;
  completedAt: Date | null;
  recoveredAt: Date | null;
}

/** Persistence port of the multi-agent module. */
export interface MultiAgentRunStore {
  findByIdempotencyKey(workspaceId: string, key: string): Promise<StoredMultiRun | null>;
  findRunningForPull(workspaceId: string, prId: string): Promise<StoredMultiRun | null>;
  createWithChildren(input: {
    workspaceId: string;
    prId: string;
    agents: { id: string; provider: string; model: string }[];
    concurrencyLimit: number;
    idempotencyKey: string | null;
    requestHash: string;
  }): Promise<{ multiRun: StoredMultiRun; runIds: string[] }>;
  getById(workspaceId: string, id: string): Promise<StoredMultiRun | null>;
  listForPull(workspaceId: string, prId: string): Promise<StoredMultiRun[]>;
  finalize(id: string, status: MultiAgentRunStatus, completedAt: Date): Promise<boolean>;
  /** Newest runs of every PR of a repo, with the PR number and title. */
  listForRepo(
    workspaceId: string,
    repoId: string,
    limit: number,
  ): Promise<{ run: StoredMultiRun; prNumber: number; prTitle: string }[]>;
  listRunning(): Promise<StoredMultiRun[]>;
  markRecovered(id: string, status: MultiAgentRunStatus, recoveredAt: Date): Promise<boolean>;
}

/** Thrown by the store when a partial unique index rejects a launch. */
export class UniqueLaunchConflict extends Error {
  constructor(message = 'unique launch conflict') {
    super(message);
    this.name = 'UniqueLaunchConflict';
  }
}

/** One linked agent run as the reviews service returns it (structural copy, no cross-module import). */
export interface LinkedRunView {
  run_id: string;
  agent_id: string | null;
  agent_name: string | null;
  provider: string | null;
  model: string | null;
  status: string | null;
  started_at: string | null;
  error: string | null;
  verdict: string | null;
  score: number | null;
  summary: string | null;
  duration_ms: number | null;
  cost_usd: number | null;
  findings: FindingRecord[];
}

/** Subset of the reviews service the multi-agent module uses (T7). */
export interface LinkedReviewRuns<TAgent extends AgentRef = AgentRef> {
  executeLinkedRuns(
    input: {
      workspaceId: string;
      prId: string;
      multiAgentRunId: string;
      perRunLimit: number;
      jobs: { agent: TAgent; runId: string }[];
    },
    logger?: unknown,
  ): Promise<void>;
  linkedRuns(workspaceId: string, multiAgentRunId: string): Promise<LinkedRunView[]>;
  findingAttribution(
    workspaceId: string,
    multiAgentRunId: string,
  ): Promise<{ finding_id: string; agent_id: string | null; run_id: string; multi_agent_run_id: string }[]>;
  failRunningLinkedRuns(multiAgentRunId: string, message: string): Promise<number>;
  runHistory(
    workspaceId: string,
    agent: { id: string; provider: string; model: string },
    limit: number,
  ): Promise<{ duration_ms: number | null; cost_usd: number | null }[]>;
  pullSummary(workspaceId: string, prId: string): Promise<{ id: string; number: number } | null>;
}

/** Agents lookup port. */
export interface AgentDirectory<TAgent extends AgentRef = AgentRef> {
  list(workspaceId: string): Promise<TAgent[]>;
}

export interface MultiAgentDeps<TAgent extends AgentRef = AgentRef> {
  store: MultiAgentRunStore;
  reviews: LinkedReviewRuns<TAgent>;
  agents: AgentDirectory<TAgent>;
  limits: { perRun: number; global: number };
  now: () => Date;
  logger?: unknown;
}
