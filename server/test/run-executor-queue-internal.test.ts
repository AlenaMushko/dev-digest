import { describe, it, expect } from 'vitest';
import PQueue from 'p-queue';
import { MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { RunBus } from '../src/platform/sse.js';
import type { Container } from '../src/platform/container.js';
import type { AgentRow, PullRow } from '../src/db/rows.js';
import { ReviewRunExecutor } from '../src/modules/reviews/run-executor.js';
import type { ReviewRepository } from '../src/modules/reviews/repository.js';
import type { AgentSlotQueue } from '../src/modules/reviews/ports.js';

/** Linked executor internals not covered by the acceptance file. */
describe('linked executor: started_at write failure', () => {
  it('a failing markRunStarted is logged and the run still completes', async () => {
    const statuses = new Map<string, string>([['run-1', 'running']]);
    const warnings: string[] = [];
    const repo = {
      getPrFilesWithRevision: async () => ({ filesHeadSha: null, files: [] }),
      getRunStatus: async (id: string) => statuses.get(id) ?? null,
      markRunStarted: async () => {
        throw new Error('db down');
      },
      insertReviewWithFindings: async () => ({ review: { id: 'rv' }, findings: [] }),
      markReviewed: async () => undefined,
      saveRunTrace: async () => undefined,
      completeAgentRun: async (id: string, v: { status: string; error?: string | null }) => {
        statuses.set(id, v.status);
      },
    };
    const container = {
      llm: async () => new MockLLMProvider('openai', { structured: { verdict: 'comment', summary: 'ok', score: 90, findings: [] } }),
      git: new MockGitClient(),
      runBus: new RunBus(),
      config: { promptLogVerbose: false },
    } as unknown as Container;
    const executor = new ReviewRunExecutor(
      container,
      repo as unknown as ReviewRepository,
      {} as Container['agentsRepo'],
      { loadPromptSkills: async () => [] },
    );
    const agent = {
      id: 'ag-1', name: 'A', provider: 'openai', model: 'm', systemPrompt: 's',
      strategy: 'single-pass', ciFailOn: 'critical', repoIntel: false, version: 1,
    } as unknown as AgentRow;
    const pull = { id: 'pr', repoId: 'repo-1', number: 1, title: 'T', base: 'main', headSha: 'h', body: null } as unknown as PullRow;
    const logger = {
      info: () => undefined, error: () => undefined, debug: () => undefined,
      warn: (_o: unknown, m?: string) => void warnings.push(m ?? ''),
    };
    await executor.executeRuns('ws', pull, { id: 'repo-1', owner: 'o', name: 'n' } as never, [{ agent, runId: 'run-1' }], logger, {
      multiAgentRunId: 'multi-1',
      perRunLimit: 1,
      processSlots: new PQueue({ concurrency: 1 }) as unknown as AgentSlotQueue,
    });
    // the run left the queue and ended in a terminal state, not stuck running
    expect(statuses.get('run-1')).toBe('done');
    // the failure was reported
    expect(warnings.some((m) => m.includes('started_at'))).toBe(true);
  });
});
