import type { LLMProvider } from '@devdigest/shared';
import type { EvalRunStore, LlmPort } from './ports.js';

/** Snapshot executor (AC-18, AC-20, AC-21). Stub: implemented in T7. */

export interface TaskQueue {
  add<T>(fn: () => Promise<T>): Promise<T>;
  onIdle(): Promise<void>;
}

export interface ExecutorDeps {
  repo: EvalRunStore;
  llm: LlmPort;
  clock: () => Date;
  /** Defaults to a `p-queue` with the given concurrency. */
  newQueue?: (concurrency: number) => TaskQueue;
}

export async function executeRun(_deps: ExecutorDeps, _runId: string): Promise<void> {
  throw new Error('NOT_IMPLEMENTED');
}

export type { LLMProvider };
