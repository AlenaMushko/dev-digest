/**
 * Types of the API data we read, plus the `DevDigestApi` port (consumed by tools,
 * implemented by the HTTP adapter in client.ts and by FakeApi in tests).
 */
import type { z } from 'zod';
import type { BlastRadius as SharedBlastRadius, Agent as SharedAgent, Repo as SharedRepo, ConventionCandidate as SharedConvention, Finding as SharedFinding, RunSummary as SharedRunSummary } from '@devdigest/shared';
import type {
  ActiveRunSchema,
  AgentSchema,
  BlastRadiusSchema,
  ConventionsPageSchema,
  ConventionSchema,
  FindingSchema,
  PullSchema,
  RepoSchema,
  ReviewSchema,
  RunSchema,
  StartReviewSchema,
} from './schemas.js';

export type Agent = z.infer<typeof AgentSchema>;
export type Repo = z.infer<typeof RepoSchema>;
export type Pull = z.infer<typeof PullSchema>;
export type Run = z.infer<typeof RunSchema>;
export type ActiveRun = z.infer<typeof ActiveRunSchema>;
export type StartReviewResult = z.infer<typeof StartReviewSchema>;
export type ApiFinding = z.infer<typeof FindingSchema>;
export type Review = z.infer<typeof ReviewSchema>;
export type Convention = z.infer<typeof ConventionSchema>;
export type ConventionsPage = z.infer<typeof ConventionsPageSchema>;
export type BlastRadius = z.infer<typeof BlastRadiusSchema>;

/** Per-call options: caller cancellation and a tighter timeout (used to honour a wait deadline). */
export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DevDigestApi {
  listAgents(opts?: CallOptions): Promise<Agent[]>;
  listRepos(opts?: CallOptions): Promise<Repo[]>;
  /** May sync PRs from GitHub and upsert them into the local DB (not a pure read). */
  listPulls(repoId: string, opts?: CallOptions): Promise<Pull[]>;
  listRuns(prId: string, opts?: CallOptions): Promise<Run[]>;
  activeRuns(prId: string, opts?: CallOptions): Promise<ActiveRun[]>;
  /** Starts a PAID review run. Never retried by the adapter. */
  startReview(prId: string, agentId: string, opts?: CallOptions): Promise<StartReviewResult>;
  cancelRun(runId: string, opts?: CallOptions): Promise<void>;
  listReviews(prId: string, opts?: CallOptions): Promise<Review[]>;
  /** Never triggers a scan; `scan: null` = never scanned. */
  listConventions(repoId: string, opts?: CallOptions): Promise<ConventionsPage>;
  /** Pure read of the local DB + prebuilt index (no GitHub sync); 404 when the PR is not stored locally. */
  getBlastRadius(repoId: string, prNumber: number, opts?: CallOptions): Promise<BlastRadius>;
}

// ---- Compile-time drift signal (type-only, no runtime import from server/) ----
// Each shared contract must stay assignable to the minimal shape we read. If the server
// renames/removes a field we depend on, `npm run typecheck` fails here.
type Assert<T extends true> = T;
export type _DriftChecks = [
  Assert<SharedAgent extends Agent ? true : false>,
  Assert<SharedBlastRadius extends BlastRadius ? true : false>,
  Assert<SharedRepo extends Repo ? true : false>,
  Assert<SharedConvention extends Convention ? true : false>,
  Assert<SharedFinding extends Pick<ApiFinding, 'id' | 'severity' | 'category' | 'title' | 'file' | 'start_line' | 'end_line' | 'rationale' | 'confidence'> ? true : false>,
  Assert<SharedRunSummary extends Pick<Run, 'run_id' | 'agent_id' | 'agent_name' | 'status' | 'error' | 'duration_ms' | 'cost_usd' | 'ran_at'> ? true : false>,
];
