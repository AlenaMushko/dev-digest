import type { LLMProvider, OnboardingGenerationStatus, RepoRef } from '@devdigest/shared';
import type { IndexState, OnboardingSnapshot } from '../repo-intel/types.js';
import type { ContainedTextResult } from '../../platform/contained-read.js';
import type { FinishInput, OnboardingRow } from './types.js';

/**
 * Ports the onboarding module depends on (onion §5). Implementations
 * (OnboardingRepository, the repo-intel facade, GitClient, the container's
 * job runner / tokenizer) satisfy them structurally and are wired in `routes.ts`.
 * No behaviour here.
 */

export interface OnboardingRepoRecord {
  id: string;
  workspaceId: string;
  owner: string;
  name: string;
  fullName: string;
  clonePath: string | null;
}

/** Storage; every lifecycle write is ONE conditional statement (D4). */
export interface OnboardingStore {
  getRepo(workspaceId: string, repoId: string): Promise<OnboardingRepoRecord | undefined>;
  getRepoForJob(repoId: string): Promise<OnboardingRepoRecord | undefined>;
  /** Row plus `dbNow` (DB clock). `undefined` when no generation ever ran. */
  readRow(repoId: string): Promise<OnboardingRow | undefined>;
  /** INSERT .. ON CONFLICT DO UPDATE .. WHERE (AC-26); the new generation id, or `null` when not claimed. */
  claim(repoId: string): Promise<{ generationId: string; status: OnboardingGenerationStatus } | null>;
  /** `queued -> running`; `false` when superseded (0 rows). */
  markRunning(repoId: string, generationId: string): Promise<boolean>;
  /** `running -> succeeded|failed` writing the tour group by the D5 rule; `false` when superseded. */
  finish(repoId: string, generationId: string, input: FinishInput): Promise<boolean>;
  /** `queued -> failed` (enqueue failed); `false` when superseded. */
  failQueued(repoId: string, generationId: string, error: 'enqueue_failed'): Promise<boolean>;
  /** Mark expired leases as `failed`/`interrupted` (AC-56); returns the number of rows. */
  reapInterrupted(): Promise<number>;
}

/** repo-intel facade subset. */
export interface RepoIntelReader {
  getOnboardingSnapshot(repoId: string): Promise<OnboardingSnapshot>;
  getIndexState(repoId: string): Promise<IndexState>;
}

/** Contained file reads: `readContainedText` with `maxBytes: 32768`. */
export interface ManifestReader {
  read(cloneRoot: string, rel: string): Promise<ContainedTextResult>;
}

/** The only git call allowed (AC-58). */
export interface HeadReader {
  currentHead(repo: RepoRef): Promise<string>;
}

export interface ModelResolver {
  resolve(workspaceId: string): Promise<{ llm: LLMProvider; model: string }>;
}

export interface JobQueue {
  enqueue(workspaceId: string, kind: string, payload: unknown): Promise<unknown>;
}

export interface Clock {
  /** Monotonic milliseconds for durations and the handler guard (never compared to DB timestamps). */
  now(): number;
}

export interface TokenCounter {
  count(text: string): number;
}

export interface CostEstimator {
  estimate(model: string, tokensIn: number, tokensOut: number): number | null;
}

/** Logs carry ids, status, durations, counts, USD and error codes only (never file text or model output). */
export interface RunLogger {
  info(fields: Record<string, string | number | boolean | null>, msg: string): void;
  warn(fields: Record<string, string | number | boolean | null>, msg: string): void;
}
