import { describe, it, expect, vi } from 'vitest';
import type { RunTrace } from '@devdigest/shared';
import { MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { RunBus } from '../src/platform/sse.js';
import type { Container } from '../src/platform/container.js';
import type { AgentRow, PullRow } from '../src/db/rows.js';
import { ReviewRunExecutor } from '../src/modules/reviews/run-executor.js';
import type { ReviewRepository } from '../src/modules/reviews/repository.js';
import type { ProjectContextSource } from '../src/modules/reviews/ports.js';

const REVIEW = { verdict: 'comment', summary: 'ok', score: 95, findings: [] };
const agent = {
  id: 'a1', name: 'A', provider: 'openai', model: 'gpt-4.1', systemPrompt: 'sys',
  strategy: 'single-pass', ciFailOn: 'critical', repoIntel: false, version: 1,
} as unknown as AgentRow;
const pull = { id: 'pr-1', repoId: 'r1', number: 1, title: 't', author: 'x', base: 'main', headSha: 'h', body: '' } as unknown as PullRow;
const repoRow = { id: 'r1', owner: 'o', name: 'n', clonePath: '/tmp/x' } as never;

async function run(pc?: ProjectContextSource, failLlm = false) {
  const llm = new MockLLMProvider('openai', { structured: REVIEW });
  const runBus = new RunBus();
  const container = {
    llm: async () => {
      if (failLlm) throw new Error('boom');
      return llm;
    },
    git: new MockGitClient(), runBus, config: { promptLogVerbose: false },
  } as unknown as Container;
  const traces: RunTrace[] = [];
  const repo = {
    getPrFiles: async () => [],
    getPrFilesWithRevision: async () => ({ filesHeadSha: null, files: [] }),
    insertReviewWithFindings: async () => ({ review: { id: 'rv' }, findings: [] }),
    markReviewed: async () => undefined,
    completeAgentRun: async () => undefined,
    saveRunTrace: async (_: string, t: RunTrace) => void traces.push(t),
  } as unknown as ReviewRepository;
  const ex = new ReviewRunExecutor(container, repo, {} as never, { loadPromptSkills: async () => [] }, undefined, pc);
  await ex.executeRuns('ws', pull, repoRow, [{ agent, runId: 'run-1' }]).catch(() => undefined);
  return traces[0]!;
}

const snapshot = {
  documents: [
    { path: 'a.md', origin: 'agent', status: 'included' as const, reason: null, tokens: 3, text: 'SECRET-BODY' },
    { path: 'b.md', origin: 'agent', status: 'skipped' as const, reason: 'too_large' as const, tokens: null, text: null },
  ],
  total_tokens: 3,
};
const source: ProjectContextSource = {
  resolveForRun: async () => ({ docs: [{ path: 'a.md', text: 'SECRET-BODY' }], snapshot }),
};

describe('executor project context', () => {
  it('calls the port resolveForRun exactly once per agent run', async () => {
    const resolveForRun = vi.fn(source.resolveForRun);
    await run({ resolveForRun });
    expect(resolveForRun).toHaveBeenCalledTimes(1);
  });
  it('logs paths only, records specs_read and the snapshot', async () => {
    const t = await run(source);
    const msgs = t.log.map((l) => l.msg);
    expect(msgs).toContain('Project context: skipped b.md (too_large)');
    expect(msgs).toContain('Project context: 1 document(s) included');
    expect(msgs.join('\n')).not.toContain('SECRET-BODY');
    expect(t.specs_read).toEqual(['a.md']);
    expect(t.project_context).toEqual(snapshot);
  });
  it('without the port: today behaviour', async () => {
    const t = await run();
    expect(t.specs_read).toEqual([]);
    expect(t.project_context ?? null).toBeNull();
  });
  it('failure before resolution leaves project_context absent', async () => {
    const t = await run(source, true);
    expect(t.project_context).toBeUndefined();
    expect(t.specs_read).toEqual([]);
  });
});
