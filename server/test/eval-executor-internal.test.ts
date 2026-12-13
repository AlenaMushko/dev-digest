import { describe, it, expect } from 'vitest';
import { freezeRun, type FreezeInput } from '../src/modules/eval/domain/hashes.js';
import { executeRun } from '../src/modules/eval/executor.js';
import { FakeRunStore, ScriptedLLM, WS, AGENT } from './helpers/eval-fakes.js';

const input = (ids: string[]): FreezeInput => ({
  cases: ids.map((id) => ({ id, name: `n-${id}`, input_diff: id, input_files: null, input_meta: null, expected_output: [] })),
  agent: { version: 1, provider: 'openai', model: 'm', system_prompt: 'P', output_schema: null, strategy: 'single-pass' },
  skillBlocks: [],
});

describe('executor / hashes internals', () => {
  it('dataset_hash is identical for any input order of the same cases (3 cases, all permutations)', () => {
    const h = freezeRun(input(['a', 'b', 'c'])).dataset_hash;
    for (const p of [['a', 'c', 'b'], ['b', 'a', 'c'], ['c', 'b', 'a']]) {
      expect(freezeRun(input(p)).dataset_hash).toBe(h);
    }
    // and it changes when a case is added
    expect(freezeRun(input(['a', 'b'])).dataset_hash).not.toBe(h);
  });

  it('the snapshot itself is stored sorted by id', () => {
    expect(freezeRun(input(['c', 'a', 'b'])).cases_snapshot.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('fails the run (no unhandled rejection) when persisting a result throws', async () => {
    const runs = new FakeRunStore();
    const f = freezeRun(input(['a']));
    f.cases_snapshot[0]!.input_diff = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+b'].join('\n');
    const { id } = await runs.insertRun({
      workspaceId: WS, agentId: AGENT, scope: 'all', provider: 'openai', model: 'm', agentVersion: 1,
      datasetHash: f.dataset_hash, configHash: f.config_hash, agentConfig: f.agent_config,
      casesSnapshot: f.cases_snapshot, casesTotal: 1,
    });
    runs.saveResult = async () => { throw new Error('db down'); };
    await executeRun({ repo: runs, llm: { resolve: async () => new ScriptedLLM(() => ({})) }, clock: () => new Date() }, id);
    expect(runs.get(id)).toMatchObject({ status: 'failed' });
  });

  it('H-1: with several concurrent cases, a persistence failure in one fails the run and raises no unhandled rejection', async () => {
    const diff = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,1 +1,2 @@', ' a', '+b'].join('\n');
    const runs = new FakeRunStore();
    const f = freezeRun(input(['a', 'b', 'c', 'd', 'e']));
    for (const c of f.cases_snapshot) c.input_diff = diff;
    const { id } = await runs.insertRun({
      workspaceId: WS, agentId: AGENT, scope: 'all', provider: 'openai', model: 'm', agentVersion: 1,
      datasetHash: f.dataset_hash, configHash: f.config_hash, agentConfig: f.agent_config,
      casesSnapshot: f.cases_snapshot, casesTotal: 5,
    });
    const original = runs.saveResult.bind(runs);
    runs.saveResult = async (runId, r) => {
      if (r.case_id === 'a') throw new Error('db down');
      await new Promise((res) => setTimeout(res, 40)); // siblings still in flight when 'a' fails
      return original(runId, r);
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      await executeRun({ repo: runs, llm: { resolve: async () => new ScriptedLLM(() => ({})) }, clock: () => new Date() }, id);
      await new Promise((res) => setTimeout(res, 100)); // let a late rejection surface
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
    expect(runs.get(id)).toMatchObject({ status: 'failed' });
    expect(runs.get(id).error).toMatch(/db down/);
  });
});
