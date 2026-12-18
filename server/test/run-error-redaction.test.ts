import { describe, it, expect } from 'vitest';
import type { RunEvent, RunTrace } from '@devdigest/shared';
import { MockGitClient } from '../src/adapters/mocks.js';
import { RunBus } from '../src/platform/sse.js';
import { RunLogger } from '../src/platform/run-logger.js';
import type { Container } from '../src/platform/container.js';
import type { AgentRow, PullRow } from '../src/db/rows.js';
import { ReviewRunExecutor } from '../src/modules/reviews/run-executor.js';
import type { ReviewRepository } from '../src/modules/reviews/repository.js';
import { redactRunError } from '../src/modules/_shared/run-error-redact.js';

/**
 * AC-107 / AC-171: the msg of every `error`-kind run event is redacted before it
 * is buffered, streamed or persisted (standalone and multi-agent runs alike),
 * and the event keeps its runId, seq, kind, t and data.
 */

const SK = 'sk-proj1234567890ABCDEFGHIJ'; // 'sk-' + 23 chars (>= 20)
const SECRETS = [SK, 'abc123', 'k1secretvalue'];
const LEAKY = `401 from provider: key ${SK}; Authorization: Bearer abc123; x-api-key: k1secretvalue`;

const hasNoSecret = (s: string) => SECRETS.every((x) => !s.includes(x));

describe('redactRunError', () => {
  it('AC-107 masks an sk- key, an Authorization Bearer value and an x-api-key value', () => {
    const out = redactRunError(LEAKY);
    // none of the three secrets survives
    expect(hasNoSecret(out)).toBe(true);
    // a mask is present in their place
    expect(out).toContain('[REDACTED]');
    // the non-secret context stays readable
    expect(out).toContain('401 from provider');
  });

  it('AC-107 the header-value rule is case-insensitive and covers a bare Bearer token', () => {
    const out = redactRunError('AUTHORIZATION: bearer ZZZ999token; X-API-KEY: Q9zSecret; sent Bearer tok_555value');
    // upper-case header names are still masked
    expect(out).not.toContain('ZZZ999token');
    expect(out).not.toContain('Q9zSecret');
    // a Bearer token outside a header is masked too
    expect(out).not.toContain('tok_555value');
  });

  it('AC-107 leaves a message without secrets unchanged', () => {
    // nothing to redact → identical text
    expect(redactRunError('Provider timeout after 30s')).toBe('Provider timeout after 30s');
  });
});

describe('RunBus.publish', () => {
  it('AC-107 redacts the msg of an error event in the buffer and for live subscribers', () => {
    const bus = new RunBus();
    const streamed: RunEvent[] = [];
    bus.subscribe('run-1', (e) => streamed.push(e));
    bus.publish('run-1', 'error', LEAKY);
    // the buffered event (replay / persisted trace source) carries no secret
    expect(hasNoSecret(bus.buffer('run-1')[0]!.msg)).toBe(true);
    // the live (SSE) listener got the redacted msg as well
    expect(hasNoSecret(streamed[0]!.msg)).toBe(true);
    // a late subscriber replaying the buffer also sees the redacted msg
    const replayed: RunEvent[] = [];
    bus.subscribe('run-1', (e) => replayed.push(e));
    expect(hasNoSecret(replayed[0]!.msg)).toBe(true);
  });

  it('AC-171 keeps runId, seq, kind, t and data of a redacted error event', () => {
    const bus = new RunBus();
    const data = { attempt: 2, nested: { ok: true } };
    bus.publish('run-9', 'info', 'first');
    const ev = bus.publish('run-9', 'error', LEAKY, data);
    // the msg itself was redacted (this is what the event-field checks below are about)
    expect(hasNoSecret(ev.msg)).toBe(true);
    // the run id is untouched
    expect(ev.runId).toBe('run-9');
    // the sequence number continues (second event)
    expect(ev.seq).toBe(2);
    // the kind stays `error`
    expect(ev.kind).toBe('error');
    // the wall-clock stamp keeps its HH:MM:SS shape
    expect(ev.t).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    // data is passed through unchanged
    expect(ev.data).toEqual(data);
    // and the buffered copy has the same non-msg fields
    const buffered = bus.buffer('run-9')[1]!;
    expect({ runId: buffered.runId, seq: buffered.seq, kind: buffered.kind, data: buffered.data }).toEqual({
      runId: 'run-9',
      seq: 2,
      kind: 'error',
      data,
    });
  });
});

describe('RunLogger.error', () => {
  it('AC-107 the persisted log lines of every fanned-out run carry the redacted msg', () => {
    const bus = new RunBus();
    const logger = new RunLogger(bus, ['run-a', 'run-b']);
    logger.error(`Run failed: ${LEAKY}`);
    for (const id of ['run-a', 'run-b']) {
      const lines = logger.logFor(id);
      // the line that would be persisted in run_traces.log has no secret
      expect(hasNoSecret(lines[0]!.msg)).toBe(true);
      // and is still an error line
      expect(lines[0]!.kind).toBe('error');
    }
  });
});

// ---- executor failure path (fakes) -----------------------------------------

const agent = {
  id: 'agent-1',
  name: 'Sec',
  provider: 'openai',
  model: 'gpt-x',
  systemPrompt: 'sys',
  strategy: 'single-pass',
  ciFailOn: 'critical',
  repoIntel: false,
  version: 1,
} as unknown as AgentRow;
const pull = { id: 'pr-1', repoId: 'repo-1', number: 1, title: 'T', base: 'main', headSha: 'h1', body: null } as unknown as PullRow;
const repoRow = { id: 'repo-1', owner: 'acme', name: 'api' } as never;

function build(failure: 'llm' | 'diff') {
  const bus = new RunBus();
  const failing = new Error(LEAKY);
  const llm = {
    id: 'openai',
    listModels: async () => [],
    complete: async () => {
      throw failing;
    },
    completeStructured: async () => {
      throw failing;
    },
    embed: async () => [],
  };
  const git = new MockGitClient();
  if (failure === 'diff') {
    git.diff = async () => {
      throw failing;
    };
  }
  const container = { llm: async () => llm, git, runBus: bus, config: { promptLogVerbose: false } } as unknown as Container;
  const completions: { runId: string; status: string; error: string | null | undefined }[] = [];
  const traces: RunTrace[] = [];
  const repo = {
    getPrFilesWithRevision: async () => {
      if (failure === 'diff') throw failing;
      return { filesHeadSha: null, files: [] };
    },
    insertReviewWithFindings: async () => ({ review: { id: 'rv' }, findings: [] }),
    markReviewed: async () => undefined,
    markRunStarted: async () => undefined,
    getRunStatus: async () => 'running',
    completeAgentRun: async (runId: string, v: { status: string; error?: string | null }) => {
      completions.push({ runId, status: v.status, error: v.error });
    },
    saveRunTrace: async (_id: string, t: RunTrace) => {
      traces.push(t);
    },
  } as unknown as ReviewRepository;
  const executor = new ReviewRunExecutor(container, repo, {} as Container['agentsRepo'], { loadPromptSkills: async () => [] });
  return { executor, bus, completions, traces };
}

describe('ReviewRunExecutor failure path', () => {
  it('AC-107 a provider error with secrets is redacted in the persisted error, the buffer and the trace log', async () => {
    const { executor, bus, completions, traces } = build('llm');
    await executor.executeRuns('ws-1', pull, repoRow, [{ agent, runId: 'run-1' }]);
    // the run failed
    expect(completions.at(-1)?.status).toBe('failed');
    // the persisted agent_runs.error has no secret
    expect(hasNoSecret(completions.at(-1)?.error ?? '')).toBe(true);
    // the persisted error still says something (it is redacted, not dropped)
    expect((completions.at(-1)?.error ?? '').length).toBeGreaterThan(0);
    // no buffered event of the run leaks a secret
    expect(bus.buffer('run-1').every((e) => hasNoSecret(e.msg))).toBe(true);
    // the persisted trace log has no secret
    expect(traces.at(-1)!.log.every((l) => hasNoSecret(l.msg))).toBe(true);
  });

  it('AC-107 a diff-load failure with secrets is redacted for every queued run', async () => {
    const { executor, bus, completions } = build('diff');
    await executor.executeRuns('ws-1', pull, repoRow, [
      { agent, runId: 'run-1' },
      { agent: { ...agent, id: 'agent-2' } as AgentRow, runId: 'run-2' },
    ]);
    // both runs were failed by the pre-work failure
    expect(completions.map((c) => c.status)).toEqual(['failed', 'failed']);
    // neither persisted error leaks a secret
    expect(completions.every((c) => hasNoSecret(c.error ?? ''))).toBe(true);
    // neither run's event buffer leaks a secret
    expect(['run-1', 'run-2'].every((id) => bus.buffer(id).every((e) => hasNoSecret(e.msg)))).toBe(true);
  });

  it('AC-171 the events of a failed run keep their sequence and kinds', async () => {
    const { executor, bus } = build('llm');
    await executor.executeRuns('ws-1', pull, repoRow, [{ agent, runId: 'run-1' }]);
    const events = bus.buffer('run-1');
    // the error events were redacted ...
    expect(events.filter((e) => e.kind === 'error').every((e) => hasNoSecret(e.msg))).toBe(true);
    // ... without changing anything else: sequence numbers stay 1..n without gaps
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    // the failure is still reported as an error-kind event
    expect(events.some((e) => e.kind === 'error')).toBe(true);
    // every event still names its own run
    expect(events.every((e) => e.runId === 'run-1')).toBe(true);
  });
});
