import { describe, it, expect, vi } from 'vitest';
import { EvalService } from '../src/modules/eval/service.js';
import type { EvalFindingReader, FindingContext } from '../src/modules/eval/ports.js';
import {
  AGENT,
  CONFIG_PATCH,
  FakeAgentReader,
  FakeCaseStore,
  FakeRunStore,
  WS,
  findingContext,
} from './helpers/eval-fakes.js';

/** M-4: `source_finding_id` must exist in the caller's workspace (404), never an FK 500 or a foreign link. */

const OTHER_WS = 'ws-2';

class ScopedFindings implements EvalFindingReader {
  private items = new Map<string, FindingContext>();
  add(ws: string, id: string, ctx: FindingContext) {
    this.items.set(`${ws}:${id}`, ctx);
  }
  async getFindingContext(ws: string, id: string) {
    return this.items.get(`${ws}:${id}`) ?? null;
  }
}

const DIFF = `diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n${CONFIG_PATCH}`;
const input = (over: Record<string, unknown> = {}) => ({
  name: 'c1',
  input_diff: DIFF,
  input_files: null,
  input_meta: null,
  expected_output: [{ expect: 'must_find' as const, file: 'src/config.ts', start_line: 12 }],
  ...over,
});

function setup() {
  const cases = new FakeCaseStore();
  const findings = new ScopedFindings();
  findings.add(WS, 'f-own', findingContext());
  findings.add(OTHER_WS, 'f-foreign', findingContext());
  const service = new EvalService({
    cases,
    runs: new FakeRunStore(),
    agents: new FakeAgentReader(),
    findings,
    executor: { run: vi.fn(async () => {}) },
    clock: () => new Date('2026-12-13T10:00:00Z'),
  });
  return { cases, service };
}

describe('M-4 source_finding_id validation', () => {
  it('rejects an unknown finding id with 404 and stores nothing', async () => {
    const t = setup();
    await expect(t.service.createCase(WS, AGENT, input({ source_finding_id: 'nope' }))).rejects.toMatchObject({ statusCode: 404 });
    expect(await t.cases.listByAgent(WS, AGENT)).toHaveLength(0);
  });

  it('rejects a finding of another workspace with 404 and stores nothing', async () => {
    const t = setup();
    await expect(t.service.createCase(WS, AGENT, input({ source_finding_id: 'f-foreign' }))).rejects.toMatchObject({ statusCode: 404 });
    expect(await t.cases.listByAgent(WS, AGENT)).toHaveLength(0);
  });

  it('keeps the same 404 even when confirm_stale is sent (the stale shortcut cannot bypass it)', async () => {
    const t = setup();
    await expect(
      t.service.createCase(WS, AGENT, input({ source_finding_id: 'f-foreign', confirm_stale: true })),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('accepts a finding of the caller workspace', async () => {
    const t = setup();
    const saved = await t.service.createCase(WS, AGENT, input({ source_finding_id: 'f-own' }));
    expect(saved.case.source_finding_id).toBe('f-own');
  });

  it('rejects re-pointing an existing case at a foreign finding on update', async () => {
    const t = setup();
    const { case: c } = await t.service.createCase(WS, AGENT, input());
    await expect(t.service.updateCase(WS, c.id, input({ source_finding_id: 'f-foreign' }))).rejects.toMatchObject({ statusCode: 404 });
  });

  it('allows updating a case that already carries its (unchanged) source link', async () => {
    const t = setup();
    const { case: c } = await t.service.createCase(WS, AGENT, input({ source_finding_id: 'f-own' }));
    const upd = await t.service.updateCase(WS, c.id, input({ name: 'renamed' }));
    expect(upd.case.source_finding_id).toBe('f-own');
  });
});
