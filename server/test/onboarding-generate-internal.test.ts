import { describe, it, expect } from 'vitest';
import type { FinishInput } from '../src/modules/onboarding/types.js';
import { GenerationRunner, type GenerationRunnerDeps } from '../src/modules/onboarding/generate.js';
import { ConfigError } from '../src/platform/errors.js';
import type { OnboardingSnapshot } from '../src/modules/repo-intel/types.js';

const snapshot = (over: Partial<OnboardingSnapshot> = {}): OnboardingSnapshot => ({
  flagOn: true,
  indexStatus: 'full',
  indexReason: null,
  indexSha: 'sha-A',
  filesIndexed: 2,
  coverage: { hotnessAvailable: false, totalCandidates: 2, bounded: 0, skippedTooLarge: 0 },
  files: [
    { path: 'src/server.ts', pagerank: 0.6, hotness: 0 },
    { path: 'src/db/client.ts', pagerank: 0.4, hotness: 0 },
  ],
  edges: [{ from: 'src/server.ts', to: 'src/db/client.ts' }],
  facts: [],
  ...over,
});

const goodOutput = {
  statements: [{ type: 'structure', text: 'Code lives in src.', evidence: ['dir:src'] }],
  critical_explanations: [],
  reading_explanations: [],
  step_comments: [],
  tasks: [],
  diagram_labels: [],
};

function setup(opts: {
  snap?: OnboardingSnapshot;
  files?: Record<string, string>;
  markRunning?: boolean;
  finishResult?: boolean;
  llm?: (req: Record<string, unknown>) => Promise<unknown>;
  resolve?: () => Promise<unknown>;
  count?: (t: string) => number;
  clockSteps?: number[];
  snapThrows?: boolean;
} = {}) {
  const calls: Record<string, unknown>[] = [];
  const finishes: FinishInput[] = [];
  const logs: Record<string, unknown>[] = [];
  const reads: string[] = [];
  let tick = 0;
  const files = opts.files ?? { 'package.json': JSON.stringify({ name: 'x', scripts: { dev: 'tsx a' } }) };
  const llmImpl = opts.llm ?? (async () => goodOutput);
  const deps: GenerationRunnerDeps = {
    store: {
      getRepoForJob: async () => ({
        id: 'r1', workspaceId: 'w1', owner: 'o', name: 'n', fullName: 'o/n', clonePath: '/clone',
      }),
      markRunning: async () => opts.markRunning ?? true,
      finish: async (_r, _g, input) => {
        finishes.push(input);
        return opts.finishResult ?? true;
      },
    },
    intel: {
      getOnboardingSnapshot: async () => {
        if (opts.snapThrows) throw new Error('boom /secret/path');
        return opts.snap ?? snapshot();
      },
      getIndexState: async () => ({ lastIndexedSha: 'sha-A' }) as never,
    },
    manifests: {
      read: async (_root, rel) => {
        reads.push(rel);
        return rel in files ? { ok: true, text: files[rel]! } : { ok: false, reason: 'not_found' };
      },
    } as GenerationRunnerDeps['manifests'],
    head: { currentHead: async () => 'sha-A' },
    model: {
      resolve: (opts.resolve ??
        (async () => ({
          model: 'm1',
          llm: {
            completeStructured: async (req: Record<string, unknown>) => {
              calls.push(req);
              const data = await llmImpl(req);
              return { data, model: 'm1', tokensIn: 10, tokensOut: 5, costUsd: null, raw: '', attempts: 1 };
            },
          },
        }))) as never,
    },
    tokens: { count: opts.count ?? ((t) => Math.ceil(t.length / 4)) },
    cost: { estimate: () => 0.001 },
    log: { info: (f) => void logs.push(f), warn: (f) => void logs.push(f) },
    clock: {
      now: () => {
        const steps = opts.clockSteps;
        return steps ? (steps[Math.min(tick++, steps.length - 1)] ?? 0) : 0;
      },
    },
    loadSystemPrompt: async () => 'SYSTEM',
  };
  return { runner: new GenerationRunner(deps), calls, finishes, logs, reads };
}

const payload = { repoId: 'r1', generationId: 'g1' };

describe('GenerationRunner internals', () => {
  it('success: one call with the pinned options, tour group written, one log line with usd', async () => {
    const t = setup();
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ maxRetries: 0, maxTokens: 6000, timeoutMs: 90000 });
    const messages = t.calls[0]!.messages as { role: string; content: string }[];
    expect(messages[0]!.content.startsWith('SYSTEM')).toBe(true);
    expect(t.finishes).toHaveLength(1);
    expect(t.finishes[0]).toMatchObject({ status: 'succeeded', error: null, llmOk: true, model: 'm1', tokensIn: 10 });
    expect(t.finishes[0]!.coverage.snapshot).toBe('consistent');
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatchObject({ generationId: 'g1', usd: 0.001, status: 'succeeded' });
  });

  it('no_facts: no manifest, index not full -> no request, no tour group', async () => {
    const t = setup({ files: {}, snap: snapshot({ indexStatus: 'none', files: [], edges: [] }) });
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(0);
    expect(t.finishes[0]).toMatchObject({ status: 'failed', error: 'no_facts', tour: null });
  });

  it('superseded generation: nothing read, nothing written, no throw', async () => {
    const t = setup({ markRunning: false });
    await expect(t.runner.run(payload)).resolves.toBeUndefined();
    expect(t.finishes).toHaveLength(0);
    expect(t.reads).toHaveLength(0);
  });

  it('stale terminal write (0 rows) stays quiet', async () => {
    const t = setup({ finishResult: false });
    await t.runner.run(payload);
    expect(t.logs).toHaveLength(0);
  });

  it('input_too_large: no request, skeleton with null tokens', async () => {
    const t = setup({ count: (x) => x.length * 1000 });
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(0);
    expect(t.finishes[0]).toMatchObject({ status: 'failed', error: 'input_too_large', tokensIn: null, llmOk: false });
    expect(t.finishes[0]!.tour).not.toBeNull();
  });

  it('ConfigError from the resolver -> no_llm_key skeleton, no request', async () => {
    const t = setup({
      resolve: async () => {
        throw new ConfigError('no key');
      },
    });
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(0);
    expect(t.finishes[0]).toMatchObject({ error: 'no_llm_key', llmOk: false });
  });

  it('deadline arithmetic: under 10 s left of the 115 s guard -> llm_timeout, no request', async () => {
    // started=0; the window check reads 106000 ms elapsed -> 9000 ms left
    const t = setup({ clockSteps: [0, 106000, 106000, 106000, 106000] });
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(0);
    expect(t.finishes[0]).toMatchObject({ error: 'llm_timeout', llmOk: false });
  });

  it('provider failure -> llm_error skeleton, still one call', async () => {
    const t = setup({
      llm: async () => {
        throw new Error('503');
      },
    });
    await t.runner.run(payload);
    expect(t.calls).toHaveLength(1);
    expect(t.finishes[0]).toMatchObject({ error: 'llm_error', llmOk: false, tokensIn: null });
  });

  it('unexpected exception -> internal_error with a short code, never throws, no message leaked', async () => {
    const t = setup({ snapThrows: true });
    await expect(t.runner.run(payload)).resolves.toBeUndefined();
    expect(t.calls).toHaveLength(0);
    expect(t.finishes[0]).toMatchObject({ status: 'failed', error: 'internal_error', tour: null });
    expect(JSON.stringify([t.finishes, t.logs])).not.toMatch(/boom|secret/);
  });

  it('log lines carry no model output or file text', async () => {
    const t = setup({
      files: { 'package.json': JSON.stringify({ name: 'FILE_TEXT_MARK', scripts: { dev: 'x' } }) },
      llm: async () => ({ ...goodOutput, statements: [{ type: 'structure', text: 'MODEL_MARK', evidence: ['dir:src'] }] }),
    });
    await t.runner.run(payload);
    expect(JSON.stringify(t.logs)).not.toMatch(/MODEL_MARK|FILE_TEXT_MARK/);
  });
});
