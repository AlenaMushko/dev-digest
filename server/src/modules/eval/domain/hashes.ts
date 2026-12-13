import type { EvalAgentConfig, EvalInputFile, EvalInputMeta, Expectation } from '@devdigest/shared';

/** Snapshot + hashing of a run (AC-17). Stub: implemented in T7. */

export interface SnapshotCase {
  id: string;
  name: string;
  input_diff: string;
  input_files: EvalInputFile[] | null;
  input_meta: EvalInputMeta | null;
  expected_output: Expectation[];
}

export interface FreezeInput {
  cases: SnapshotCase[];
  agent: {
    version: number;
    provider: string;
    model: string;
    system_prompt: string;
    output_schema: unknown | null;
    strategy: 'auto' | 'single-pass' | 'map-reduce';
  };
  skillBlocks: { name: string; version: number; body: string }[];
}

export interface FrozenRun {
  cases_snapshot: SnapshotCase[];
  agent_config: EvalAgentConfig;
  /** Full SHA-256 hex; the API shows only the first 8 characters. */
  dataset_hash: string;
  config_hash: string;
  agent_version: number;
}

export function canonicalJson(_v: unknown): string {
  throw new Error('NOT_IMPLEMENTED');
}

export function sha256Hex(_s: string): string {
  throw new Error('NOT_IMPLEMENTED');
}

/** Deep-copies its input: later edits to cases / agent / skills never reach the result. */
export function freezeRun(_input: FreezeInput): FrozenRun {
  throw new Error('NOT_IMPLEMENTED');
}
