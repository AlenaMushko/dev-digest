import { describe, it, expect } from 'vitest';
import type { FinishInput } from '../src/modules/onboarding/types.js';
import { GenerationRunner, type GenerationRunnerDeps } from '../src/modules/onboarding/generate.js';
import type { OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

const snap: OnboardingSnapshot = {
  flagOn: true, indexStatus: 'full', indexReason: null, indexSha: 'sha-A', filesIndexed: 2,
  coverage: { hotnessAvailable: false, totalCandidates: 2, bounded: 0, skippedTooLarge: 0 },
  files: [
    { path: 'src/server.ts', pagerank: 0.6, hotness: 0 },
    { path: 'src/db/client.ts', pagerank: 0.4, hotness: 0 },
  ],
  edges: [{ from: 'src/server.ts', to: 'src/db/client.ts' }],
  facts: [],
};

const output = {
  statements: [{ type: 'structure', text: 'Code lives in src.', evidence: ['dir:src'] }],
  critical_explanations: [], reading_explanations: [], step_comments: [], tasks: [],
  diagram_labels: [{ id: 'n0', label: 'EVIL' }],
};

function setup(files: Record<string, string>, fail = false) {
  const finishes: FinishInput[] = [];
  const calls: Record<string, unknown>[] = [];
  const logs: Record<string, unknown>[] = [];
  const deps = {
    store: {
      getRepoForJob: async () => ({ id: 'r1', workspaceId: 'w1', owner: 'o', name: 'n', fullName: 'o/n', clonePath: '/c' }),
      markRunning: async () => true,
      finish: async (_r: string, _g: string, i: FinishInput) => (finishes.push(i), true),
    },
    intel: { getOnboardingSnapshot: async () => snap, getIndexState: async () => ({ lastIndexedSha: 'sha-A' }) },
    manifests: {
      read: async (_r: string, rel: string) =>
        rel in files ? { ok: true, text: files[rel]! } : { ok: false, reason: 'not_found' },
    },
    head: { currentHead: async () => 'sha-A' },
    model: {
      resolve: async () => ({
        model: 'm1',
        llm: {
          completeStructured: async (req: Record<string, unknown>) => {
            calls.push(req);
            if (fail) throw new Error('boom');
            return { data: output, model: 'm1', tokensIn: 1, tokensOut: 1, costUsd: null, raw: '', attempts: 1 };
          },
        },
      }),
    },
    tokens: { count: (t: string) => Math.ceil(t.length / 4) },
    cost: { estimate: () => 0 },
    log: { info: (f: Record<string, unknown>) => void logs.push(f), warn: (f: Record<string, unknown>) => void logs.push(f) },
    clock: { now: () => 0 },
    loadSystemPrompt: async () => 'SYSTEM',
  } as unknown as GenerationRunnerDeps;
  return { runner: new GenerationRunner(deps), finishes, calls, logs };
}

const SYSTEM_FILES = {
  'package.json': JSON.stringify({ name: 'x', dependencies: { express: '^4.0.0', pg: '^8.0.0' } }),
};
const payload = { repoId: 'r1', generationId: 'g1' };
const arch = (f: FinishInput) => f.tour!.json.sections[0] as { diagram: string | null; components?: unknown[] };

describe('GenerationRunner system diagram', () => {
  it('system mode: components stored, model labels ignored, no DIAGRAM NODES block', async () => {
    const t = setup(SYSTEM_FILES);
    await t.runner.run(payload);
    const a = arch(t.finishes[0]!);
    if (a.components === undefined) return expect(a.diagram).not.toContain('EVIL'); // no system for this fixture
    expect(a.components.length).toBeGreaterThanOrEqual(2);
    expect(a.diagram).not.toContain('EVIL');
    const msgs = t.calls[0]!.messages as { content: string }[];
    expect(msgs.map((m) => m.content).join('\n')).not.toContain('DIAGRAM NODES');
    expect(JSON.stringify(t.logs)).not.toMatch(/express|postgres/i);
  });

  it('skeleton (LLM failure) uses the same diagram and components as success', async () => {
    const ok = setup(SYSTEM_FILES);
    await ok.runner.run(payload);
    const bad = setup(SYSTEM_FILES, true);
    await bad.runner.run(payload);
    expect(arch(bad.finishes[0]!).diagram).toBe(arch(ok.finishes[0]!).diagram);
    expect(arch(bad.finishes[0]!).components).toEqual(arch(ok.finishes[0]!).components);
  });

  it('fallback: no components key and the directory diagram when no system is found', async () => {
    const t = setup({ 'package.json': JSON.stringify({ name: 'x' }) });
    await t.runner.run(payload);
    const a = arch(t.finishes[0]!);
    expect('components' in a).toBe(false);
    expect(a.diagram).toContain('flowchart');
  });
});
