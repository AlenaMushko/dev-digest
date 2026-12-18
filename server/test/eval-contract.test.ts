import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCompare,
  EvalDashboardAgent,
  EvalDashboardAll,
  EvalRunDetail,
  EvalRunResult,
  EvalRunStartResponse,
  EvalRunSummary,
} from '@devdigest/shared';

/** AC-7 (and the schema half of AC-51): the eval contracts, in both vendor copies. */

const SERVER = join(__dirname, '../src/vendor/shared');
const CLIENT = join(__dirname, '../../client/src/vendor/shared');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const keysOf = (schema: unknown): string[] => Object.keys((schema as { shape: object }).shape);

describe('AC-7 contract copies', () => {
  it('AC-7 keeps the server and client vendor/shared copies byte-identical', () => {
    const s = walk(SERVER).map((p) => relative(SERVER, p)).sort();
    const c = walk(CLIENT).map((p) => relative(CLIENT, p)).sort();
    // the same set of files exists in both copies
    expect(c).toEqual(s);
    // and every file is byte-for-byte equal
    const differing = s.filter((f) => !readFileSync(join(SERVER, f)).equals(readFileSync(join(CLIENT, f))));
    expect(differing).toEqual([]);
  });

  it('AC-7 replaces citation_accuracy by grounding_pass_rate everywhere in the contracts', () => {
    for (const root of [SERVER, CLIENT]) {
      for (const f of walk(root)) {
        // no contract file mentions the old metric name
        expect({ f: relative(root, f), old: readFileSync(f, 'utf8').includes('citation_accuracy') }).toEqual({
          f: relative(root, f),
          old: false,
        });
      }
    }
    // the run summary carries the new metric
    expect(keysOf(EvalRunSummary)).toContain('grounding_pass_rate');
  });

  it('AC-7 types input_files as {path, content}[] or null and expected_output as an expectation array', () => {
    const base = { name: 'n', input_diff: 'd', expected_output: [] };
    // a list of path/content pairs is accepted
    expect(EvalCaseInput.safeParse({ ...base, input_files: [{ path: 'a.ts', content: 'x' }] }).success).toBe(true);
    // null is accepted
    expect(EvalCaseInput.safeParse({ ...base, input_files: null }).success).toBe(true);
    // a bare string is not a file list
    expect(EvalCaseInput.safeParse({ ...base, input_files: 'a.ts' }).success).toBe(false);
    // entries need both path and content
    expect(EvalCaseInput.safeParse({ ...base, input_files: [{ path: 'a.ts' }] }).success).toBe(false);
    // expected_output must be an array, not an object
    expect(EvalCaseInput.safeParse({ ...base, expected_output: { file: 'a.ts' } }).success).toBe(false);
    // and every item must be a valid expectation
    expect(EvalCaseInput.safeParse({ ...base, expected_output: [{ file: '', start_line: 1 }] }).success).toBe(false);
  });

  it('AC-7 exposes dataset_version and config_version on a run but never the full hashes', () => {
    const keys = keysOf(EvalRunSummary);
    // 8-character prefixes are part of the API
    expect(keys).toEqual(expect.arrayContaining(['dataset_version', 'config_version']));
    // the full hashes stay internal
    expect(keys).not.toContain('dataset_hash');
    expect(keys).not.toContain('config_hash');
  });

  it('AC-7 records every run field of AC-21 on the summary', () => {
    // AC-21 fields that the API exposes (hashes are replaced by versions)
    expect(keysOf(EvalRunSummary)).toEqual(
      expect.arrayContaining([
        'agent_id', 'scope', 'status', 'provider', 'model', 'agent_version', 'cases_total', 'cases_passed',
        'errored_cases', 'recall', 'precision', 'grounding_pass_rate', 'invalid_citations', 'tp', 'fp', 'fn',
        'cost_usd', 'tokens_in', 'tokens_out', 'duration_ms', 'error', 'created_at', 'started_at', 'finished_at',
      ]),
    );
  });

  it('AC-7 defines the case, draft, result, compare, dashboard and start-run shapes', () => {
    // case row
    expect(keysOf(EvalCase)).toEqual(expect.arrayContaining(['source_finding_id', 'created_at', 'updated_at', 'expected_output']));
    // draft
    expect(keysOf(EvalCaseDraft)).toEqual(
      expect.arrayContaining(['name', 'input_diff', 'expected_output', 'stale_diff', 'existing_case_id', 'redactions']),
    );
    // per-case result
    expect(keysOf(EvalRunResult)).toEqual(
      expect.arrayContaining(['case_id', 'status', 'findings', 'dropped', 'tp', 'fp', 'fn', 'invalid_citations', 'expected', 'got', 'pass']),
    );
    // compare
    expect(keysOf(EvalCompare)).toEqual(expect.arrayContaining(['config_changed', 'deltas', 'per_case', 'warnings']));
    // start-run response
    expect(keysOf(EvalRunStartResponse)).toEqual(['run_id', 'status']);
  });

  it('AC-51 keeps snapshots, config and per-case results out of summary and dashboard schemas', () => {
    const heavy = ['cases_snapshot', 'agent_config', 'results', 'findings'];
    for (const schema of [EvalRunSummary, EvalDashboardAgent, EvalDashboardAll]) {
      // none of the heavy keys sits on the top level of a list-style schema
      expect(keysOf(schema).filter((k) => heavy.includes(k))).toEqual([]);
    }
    // the detail schema is where config and results live
    expect(keysOf(EvalRunDetail)).toEqual(expect.arrayContaining(['agent_config', 'results']));
  });
});
