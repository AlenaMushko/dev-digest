import { describe, it, expect, vi } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { MockLLMProvider } from '../src/adapters/mocks.js';
import { executeRun } from '../src/modules/eval/executor.js';
import { slugifyName } from '../src/modules/eval/domain/builders.js';
import { EvalService } from '../src/modules/eval/service.js';
import {
  AGENT,
  CONFIG_PATCH,
  FakeAgentReader,
  FakeCaseStore,
  FakeFindingReader,
  FakeRunStore,
  WS,
  findingContext,
} from './helpers/eval-fakes.js';

/**
 * Draft from a finding + case save (spec AC-9, AC-10, AC-13, AC-14, AC-15; also AC-3 and the
 * 100-case limit of AC-6 at service level). Fakes behind the module ports, a scripted-nothing
 * MockLLMProvider proves that neither path calls a model.
 */

const SK = 'sk_' + 'live_' + 'a1b2c3d4e5f6'.repeat(2);

function setup() {
  const cases = new FakeCaseStore();
  const runs = new FakeRunStore();
  const agents = new FakeAgentReader();
  const findings = new FakeFindingReader();
  findings.items.set('f1', findingContext());
  const llm = new MockLLMProvider('openai');
  const clock = () => new Date('2026-12-13T10:00:00Z');
  const executor = { run: vi.fn((id: string) => executeRun({ repo: runs, llm: { resolve: async () => llm }, clock }, id)) };
  const service = new EvalService({ cases, runs, agents, findings, executor, clock });
  return { cases, runs, agents, findings, llm, executor, service };
}

const DIFF = `diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n${CONFIG_PATCH}`;
const caseInput = (over: Record<string, unknown> = {}) => ({
  name: 'stripe-key-leak',
  input_diff: DIFF,
  input_files: null,
  input_meta: null,
  expected_output: [{ expect: 'must_find' as const, file: 'src/config.ts', start_line: 12, end_line: 12 }],
  ...over,
});

describe('AC-10 slug names', () => {
  it('AC-10 slugs the finding title to lowercase hyphenated words', () => {
    // spaces become hyphens, case is lowered
    expect(slugifyName('Hardcoded Stripe secret key', new Set())).toBe('hardcoded-stripe-secret-key');
    // punctuation is dropped, existing hyphens survive
    expect(slugifyName('Retry-After header omitted on 429!', new Set())).toBe('retry-after-header-omitted-on-429');
    expect(slugifyName('SSRF: untrusted URL', new Set())).toBe('ssrf-untrusted-url');
  });

  it('AC-10 adds -2, -3 on a collision', () => {
    const t = 'Hardcoded Stripe secret key';
    // the base slug is taken
    expect(slugifyName(t, new Set(['hardcoded-stripe-secret-key']))).toBe('hardcoded-stripe-secret-key-2');
    // base and -2 are taken
    expect(slugifyName(t, new Set(['hardcoded-stripe-secret-key', 'hardcoded-stripe-secret-key-2']))).toBe(
      'hardcoded-stripe-secret-key-3',
    );
  });

  it('AC-10 keeps a very long title within the 120-character name limit, suffix included', () => {
    const long = 'word '.repeat(60);
    const first = slugifyName(long, new Set());
    const second = slugifyName(long, new Set([first]));
    // both fit the limit and differ
    expect(first.length).toBeLessThanOrEqual(120);
    expect(second.length).toBeLessThanOrEqual(120);
    expect(second).not.toBe(first);
  });
});

describe('AC-9 / AC-10 draft from a finding', () => {
  it('AC-10 builds a must_find draft for an accepted finding from the finding\'s file patch only', async () => {
    const { service } = setup();
    const d = await service.draftFromFinding(WS, 'f1');
    // name is the slug of the title
    expect(d.name).toBe('hardcoded-stripe-secret-key');
    // the diff keeps the patch (and its hunk header) verbatim
    expect(d.input_diff).toContain(CONFIG_PATCH);
    // exactly one file, with the original new-side line numbers
    const parsed = parseUnifiedDiff(d.input_diff);
    expect(parsed.files.map((f) => f.path)).toEqual(['src/config.ts']);
    expect(parsed.files[0]!.hunks[0]).toMatchObject({ newStart: 10 });
    // PR title and body travel as meta
    expect(d.input_meta).toMatchObject({ pr_title: 'Add billing config', pr_body: 'Wires Stripe.' });
    // one expectation from the finding, must_find because it was accepted
    expect(d.expected_output).toEqual([
      {
        expect: 'must_find',
        file: 'src/config.ts',
        start_line: 12,
        end_line: 12,
        severity: 'CRITICAL',
        category: 'security',
        title: 'Hardcoded Stripe secret key',
      },
    ]);
    // files are not part of a draft
    expect(d.input_files).toBeNull();
  });

  it('AC-10 uses must_not_flag for a dismissed finding', async () => {
    const { service, findings } = setup();
    const base = findingContext();
    findings.items.set('f1', findingContext({ finding: { ...base.finding, accepted_at: null, dismissed_at: '2026-12-02T10:00:00.000Z' } }));
    const d = await service.draftFromFinding(WS, 'f1');
    // a dismissed finding becomes "must not flag"
    expect(d.expected_output[0]!.expect).toBe('must_not_flag');
  });

  it('AC-10 suffixes the name when the agent already has a case with the slug', async () => {
    const { service, cases } = setup();
    cases.seed({ name: 'hardcoded-stripe-secret-key' });
    // the slug is taken, so the draft proposes -2
    expect((await service.draftFromFinding(WS, 'f1')).name).toBe('hardcoded-stripe-secret-key-2');
  });

  it('AC-9 persists nothing and calls no model when building a draft', async () => {
    const { service, cases, runs, llm, executor } = setup();
    await service.draftFromFinding(WS, 'f1');
    // no case row was written
    expect(cases.rows).toHaveLength(0);
    // no run was created or started
    expect(runs.runs).toHaveLength(0);
    expect(executor.run).not.toHaveBeenCalled();
    // the LLM was never touched
    expect(llm.calls).toHaveLength(0);
  });

  it('AC-10 masks secrets in the patch and the PR text and reports the counts', async () => {
    const { service, findings } = setup();
    findings.items.set(
      'f1',
      findingContext({
        patch: `${CONFIG_PATCH}\n+  const k = "${SK}";`,
        pr: { title: 'Add billing config', body: `key is ${SK}`, files_head_sha: 'sha-1' },
      }),
    );
    const d = await service.draftFromFinding(WS, 'f1');
    // the secret is gone from the diff and from the PR body
    expect(d.input_diff.includes(SK)).toBe(false);
    expect(String((d.input_meta as { pr_body?: string }).pr_body).includes(SK)).toBe(false);
    // two sk secrets were masked
    expect(d.redactions.sk).toBe(2);
  });

  it('AC-9 answers 404 for an unknown or foreign-workspace finding', async () => {
    const { service } = setup();
    // unknown id
    await expect(service.draftFromFinding(WS, 'nope')).rejects.toMatchObject({ statusCode: 404 });
    // right id, other workspace
    await expect(service.draftFromFinding('ws-other', 'f1')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('AC-9 EC-17 answers 422 no_patch when the file has no patch', async () => {
    const { service, findings } = setup();
    findings.items.set('f1', findingContext({ patch: null }));
    // binary / too-large file: the user must create the case by hand
    await expect(service.draftFromFinding(WS, 'f1')).rejects.toMatchObject({ statusCode: 422, code: 'no_patch' });
  });

  it('AC-9 EC-14 EC-15 answers 422 when the finding has no agent', async () => {
    const { service, findings } = setup();
    findings.items.set('f1', findingContext({ review: { agent_id: null, head_sha: 'sha-1' } }));
    // a hook-detector finding has no agent to own the case
    await expect(service.draftFromFinding(WS, 'f1')).rejects.toMatchObject({ statusCode: 422 });
  });
});

describe('AC-14 duplicate source finding', () => {
  it('AC-14 EC-18 returns existing_case_id when the agent already has a case from this finding', async () => {
    const { service, cases } = setup();
    const existing = cases.seed({ name: 'older-case', source_finding_id: 'f1' });
    // the draft points at the saved case
    expect((await service.draftFromFinding(WS, 'f1')).existing_case_id).toBe(existing.id);
  });

  it('AC-14 returns null when no case exists, when another agent owns it, or in another workspace', async () => {
    const { service, cases } = setup();
    // nothing saved yet
    expect((await service.draftFromFinding(WS, 'f1')).existing_case_id).toBeNull();
    // same finding, but the case belongs to a different agent
    cases.seed({ name: 'x', source_finding_id: 'f1' }, WS, 'agent-2');
    expect((await service.draftFromFinding(WS, 'f1')).existing_case_id).toBeNull();
    // same agent, other workspace
    cases.seed({ name: 'y', source_finding_id: 'f1' }, 'ws-other', AGENT);
    expect((await service.draftFromFinding(WS, 'f1')).existing_case_id).toBeNull();
  });
});

describe('AC-15 stale diff', () => {
  it('AC-15 flags stale_diff when the review head differs from the PR files head', async () => {
    const { service, findings } = setup();
    findings.items.set('f1', findingContext({ review: { agent_id: AGENT, head_sha: 'sha-1' }, pr: { title: 't', body: 'b', files_head_sha: 'sha-2' } }));
    // the patch may be from another revision
    expect((await service.draftFromFinding(WS, 'f1')).stale_diff).toBe(true);
  });

  it('AC-15 does not flag a diff whose head shas agree', async () => {
    const { service } = setup();
    // same sha on both sides
    expect((await service.draftFromFinding(WS, 'f1')).stale_diff).toBe(false);
  });

  it('AC-15 EC-16 rejects a finding-made create without confirm_stale with 409 stale_diff_unconfirmed', async () => {
    const { service, findings, cases } = setup();
    findings.items.set('f1', findingContext({ pr: { title: 't', body: 'b', files_head_sha: 'sha-2' } }));
    const input = caseInput({ source_finding_id: 'f1' });
    // the server recomputes staleness itself and refuses
    await expect(service.createCase(WS, AGENT, input as never)).rejects.toMatchObject({
      statusCode: 409,
      code: 'stale_diff_unconfirmed',
    });
    // nothing was saved
    expect(cases.rows).toHaveLength(0);
    // confirm_stale: false does not help
    await expect(service.createCase(WS, AGENT, { ...input, confirm_stale: false } as never)).rejects.toMatchObject({ code: 'stale_diff_unconfirmed' });
  });

  it('AC-15 saves a stale finding-made case once confirm_stale is true', async () => {
    const { service, findings, cases } = setup();
    findings.items.set('f1', findingContext({ pr: { title: 't', body: 'b', files_head_sha: 'sha-2' } }));
    const saved = await service.createCase(WS, AGENT, caseInput({ source_finding_id: 'f1', confirm_stale: true }) as never);
    // the case exists and remembers its finding
    expect(saved.case.source_finding_id).toBe('f1');
    expect(cases.rows).toHaveLength(1);
  });

  it('AC-15 needs no confirmation for a fresh diff or for a hand-made case', async () => {
    const { service, findings } = setup();
    // fresh finding-made case
    await expect(service.createCase(WS, AGENT, caseInput({ source_finding_id: 'f1' }) as never)).resolves.toBeDefined();
    // a hand-made case on a stale PR has no finding to compare, so it is never blocked
    findings.items.set('f1', findingContext({ pr: { title: 't', body: 'b', files_head_sha: 'sha-2' } }));
    await expect(service.createCase(WS, AGENT, caseInput({ name: 'manual' }) as never)).resolves.toBeDefined();
  });

  it('AC-15 still applies diff validation to a confirmed stale case', async () => {
    const { service, findings } = setup();
    findings.items.set('f1', findingContext({ pr: { title: 't', body: 'b', files_head_sha: 'sha-2' } }));
    const bad = caseInput({
      source_finding_id: 'f1',
      confirm_stale: true,
      expected_output: [{ expect: 'must_find', file: 'src/config.ts', start_line: 900 }],
    });
    // line 900 is outside the diff: 422 even though the user confirmed
    await expect(service.createCase(WS, AGENT, bad as never)).rejects.toMatchObject({ statusCode: 422 });
  });
});

describe('AC-13 saving a case', () => {
  it('AC-13 persists the case without starting a run or calling a model', async () => {
    const { service, cases, runs, llm, executor } = setup();
    const saved = await service.createCase(WS, AGENT, caseInput() as never);
    // the case is stored under the agent
    expect(cases.rows).toHaveLength(1);
    expect(saved.case).toMatchObject({ name: 'stripe-key-leak', owner_kind: 'agent', owner_id: AGENT });
    // no run exists and none was started
    expect(runs.runs).toHaveLength(0);
    expect(executor.run).not.toHaveBeenCalled();
    // no LLM call
    expect(llm.calls).toHaveLength(0);
  });

  it('AC-13 an update also starts nothing', async () => {
    const { service, runs, llm, executor } = setup();
    const { case: c } = await service.createCase(WS, AGENT, caseInput() as never);
    const updated = await service.updateCase(WS, c.id, caseInput({ name: 'renamed' }) as never);
    // the name changed
    expect(updated.case.name).toBe('renamed');
    // still no run and no model call
    expect(runs.runs).toHaveLength(0);
    expect(executor.run).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
  });

  it('AC-48 masks secrets before persisting and returns the redaction counts', async () => {
    const { service, cases } = setup();
    const saved = await service.createCase(WS, AGENT, caseInput({ input_diff: `${DIFF}\n+  const k = "${SK}";` }) as never);
    // the stored diff no longer holds the secret
    expect(cases.rows[0]!.input_diff.includes(SK)).toBe(false);
    // the response reports what was masked
    expect(saved.redactions.sk).toBe(1);
  });

  it('AC-5 rejects an expectation outside the diff with 422 and the offending index', async () => {
    const { service, cases } = setup();
    const bad = caseInput({
      expected_output: [
        { expect: 'must_find', file: 'src/config.ts', start_line: 12 },
        { expect: 'must_find', file: 'src/nope.ts', start_line: 1 },
      ],
    });
    // 422, naming index 1
    await expect(service.createCase(WS, AGENT, bad as never)).rejects.toMatchObject({
      statusCode: 422,
      details: expect.objectContaining({ index: 1 }),
    });
    // nothing persisted
    expect(cases.rows).toHaveLength(0);
  });

  it('AC-47 rejects contradictory expectations with 422 and both indices', async () => {
    const { service } = setup();
    const bad = caseInput({
      expected_output: [
        { expect: 'must_find', file: 'src/config.ts', start_line: 11, end_line: 12 },
        { expect: 'must_not_flag', file: 'src/config.ts', start_line: 12 },
      ],
    });
    await expect(service.createCase(WS, AGENT, bad as never)).rejects.toMatchObject({
      statusCode: 422,
      code: 'contradictory_expectations',
      details: expect.objectContaining({ indices: [0, 1] }),
    });
  });

  it('AC-3 answers 404 for an agent that is not in the workspace', async () => {
    const { service, agents } = setup();
    agents.agent = null;
    // unknown agent
    await expect(service.createCase(WS, AGENT, caseInput() as never)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('AC-3 answers 409 for a second case with the same name under the same agent', async () => {
    const { service } = setup();
    await service.createCase(WS, AGENT, caseInput() as never);
    // the unique violation is recognised through its cause chain
    await expect(service.createCase(WS, AGENT, caseInput() as never)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('AC-6 refuses a 101st case for an agent with 413 or 422', async () => {
    const { service, cases } = setup();
    for (let i = 0; i < 100; i++) cases.seed({ name: `c-${i}` });
    const err = await service.createCase(WS, AGENT, caseInput({ name: 'one-too-many' }) as never).catch((e) => e);
    // the limit is 100 cases per agent
    expect([413, 422]).toContain(err.statusCode);
  });

  it('AC-6 answers 413 for an oversized diff', async () => {
    const { service } = setup();
    // 200 KB + 1 byte
    await expect(
      service.createCase(WS, AGENT, caseInput({ input_diff: 'x'.repeat(200 * 1024 + 1) }) as never),
    ).rejects.toMatchObject({ statusCode: 413 });
  });
});
