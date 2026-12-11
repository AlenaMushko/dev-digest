import { describe, it, expect } from 'vitest';
import { RunTrace, ProjectContextSnapshot } from '@devdigest/shared';

const BASE = {
  config: { agent: 'Security Reviewer', model: 'gpt-4.1', pr: 482, source: 'local' },
  stats: { duration_ms: 1, tokens_in: 1, tokens_out: 1, findings: 0, grounding: '0/0 passed' },
  prompt_assembly: { system: 's', user: 'u' },
  tool_calls: [],
  raw_output: '{}',
  memory_pulled: [],
  specs_read: [],
  log: [],
};

describe('RunTrace.project_context contract', () => {
  it('AC-32 parses a snapshot with included and skipped documents', () => {
    const snapshot = {
      documents: [
        { path: 'specs/a.md', origin: 'agent', status: 'included', reason: null, tokens: 12, text: 'body' },
        { path: 'docs/b.md', origin: 'Skill X', status: 'skipped', reason: 'too_large', tokens: null, text: null },
      ],
      total_tokens: 12,
    };
    const t = RunTrace.parse({ ...BASE, project_context: snapshot });
    expect(t.project_context).toEqual(snapshot);
  });

  it('AC-32 rejects an unknown skip reason or status', () => {
    const doc = { path: 'a.md', origin: 'agent', status: 'skipped', reason: 'nope', tokens: null, text: null };
    expect(ProjectContextSnapshot.safeParse({ documents: [doc], total_tokens: 0 }).success).toBe(false);
    expect(
      ProjectContextSnapshot.safeParse({ documents: [{ ...doc, reason: null, status: 'weird' }], total_tokens: 0 }).success,
    ).toBe(false);
  });

  it('AC-38 NFR-7 a legacy trace JSON without the field parses', () => {
    const t = RunTrace.parse(BASE);
    expect(t.project_context ?? null).toBeNull();
  });

  it('EC-19 a failed-run trace with null or empty snapshot parses', () => {
    expect(RunTrace.safeParse({ ...BASE, project_context: null }).success).toBe(true);
    expect(RunTrace.safeParse({ ...BASE, project_context: { documents: [], total_tokens: 0 } }).success).toBe(true);
  });
});
