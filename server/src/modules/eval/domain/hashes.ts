import { createHash } from 'node:crypto';
import type { EvalAgentConfig, EvalInputFile, EvalInputMeta, Expectation } from '@devdigest/shared';

/** Snapshot + hashing of a run (AC-17).  */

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

/** JSON with object keys sorted at every depth; array order is kept. */
export function canonicalJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      return Object.fromEntries(
        Object.entries(x as Record<string, unknown>)
          .filter(([, val]) => val !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, val]) => [k, norm(val)]),
      );
    }
    return x;
  };
  return JSON.stringify(norm(v));
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** Deep-copies its input: later edits to cases / agent / skills never reach the result. */
export function freezeRun(input: FreezeInput): FrozenRun {
  const cases = structuredClone(input.cases).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const agent_config: EvalAgentConfig = {
    provider: input.agent.provider,
    model: input.agent.model,
    system_prompt: input.agent.system_prompt,
    output_schema: structuredClone(input.agent.output_schema),
    strategy: input.agent.strategy,
    skills: structuredClone(input.skillBlocks),
  };
  // Hashed content: case ids are for ordering only, never part of the dataset identity.
  const dataset = cases.map((c) => ({
    name: c.name,
    input_diff: c.input_diff,
    input_files: c.input_files,
    input_meta: c.input_meta,
    expected_output: c.expected_output,
  }));
  return {
    cases_snapshot: cases,
    agent_config,
    dataset_hash: sha256Hex(canonicalJson(dataset)),
    config_hash: sha256Hex(canonicalJson(agent_config)),
    agent_version: input.agent.version,
  };
}
