import { describe, it, expect } from 'vitest';
import type { AgentColumnStatus, FindingGroup, FindingRecord, Severity } from '@devdigest/shared';
import {
  groupFindings,
  normalizePath,
  titleTokens,
  titleSimilarity,
} from '../src/modules/multi-agent/domain/grouping.js';

/**
 * Deterministic cross-agent grouping (spec "Findings grouping and conflict
 * semantics"). Pure function: no fakes, literal hand-checkable inputs.
 *
 * Title fixtures use disjoint-ish words so the Jaccard values are easy to count:
 *   T_ABC = {alpha, bravo, charlie}
 *   T_BCD = {bravo, charlie, delta}      J(ABC, BCD) = 2/4 = 0.5
 *   T_CDE = {charlie, delta, echo}       J(BCD, CDE) = 2/4 = 0.5, J(ABC, CDE) = 1/5 = 0.2
 *   T_DEF = {delta, echo, foxtrot}       J(CDE, DEF) = 0.5, J(BCD, DEF) = 1/5
 */
const T_ABC = 'alpha bravo charlie';
const T_BCD = 'bravo charlie delta';
const T_CDE = 'charlie delta echo';
const T_DEF = 'delta echo foxtrot';

type FOpts = Partial<Pick<FindingRecord, 'severity' | 'category' | 'title' | 'file' | 'start_line' | 'end_line'>>;

function f(id: string, o: FOpts = {}): FindingRecord {
  return {
    id,
    severity: o.severity ?? 'WARNING',
    category: o.category ?? 'bug',
    title: o.title ?? T_ABC,
    file: o.file ?? 'src/a.ts',
    start_line: o.start_line ?? 10,
    end_line: o.end_line ?? 20,
    rationale: 'r',
    suggestion: null,
    confidence: 0.9,
    kind: 'finding',
    review_id: `rv-${id}`,
    accepted_at: null,
    dismissed_at: null,
  };
}

const run = (
  run_id: string,
  status: AgentColumnStatus,
  findings: FindingRecord[] = [],
  agent: { id: string | null; name: string | null } = { id: `ag-${run_id}`, name: `Agent ${run_id}` },
) => ({ run_id, agent_id: agent.id, agent_name: agent.name, status, findings });

/** Finding ids of the `flagged` takes of a group, sorted. */
const members = (g: FindingGroup) => g.takes.flatMap((t) => t.finding_ids).sort();
const takeOf = (g: FindingGroup, runId: string) => g.takes.find((t) => t.run_id === runId)!;

describe('normalizePath', () => {
  it.each([
    ['./src/a.ts', 'src/a.ts'],
    ['././src/a.ts', 'src/a.ts'],
    ['src//a.ts', 'src/a.ts'],
    ['src\\a.ts', 'src/a.ts'],
    ['/src/a.ts', 'src/a.ts'],
    ['.\\src\\a.ts', 'src/a.ts'],
    ['src/a.ts', 'src/a.ts'],
  ])('AC-88 %j normalizes to src/a.ts', (input, expected) => {
    // every spelling of the same path collapses to one form
    expect(normalizePath(input)).toBe(expected);
  });

  it('AC-88 keeps the case: Src/a.ts is not src/a.ts', () => {
    // git paths are case-sensitive, so the case is preserved
    expect(normalizePath('Src/a.ts')).toBe('Src/a.ts');
    // and it differs from the lower-case spelling
    expect(normalizePath('Src/a.ts')).not.toBe(normalizePath('src/a.ts'));
  });

  it.each(['', './', '/', '../etc/passwd', 'src/../a.ts', 'C:\\x\\a.ts', 'c:/x/a.ts'])(
    'AC-89 %j is an invalid path',
    (input) => {
      // empty, parent-segment and drive-letter paths cannot be compared
      expect(normalizePath(input)).toBeNull();
    },
  );
});

describe('titleTokens / titleSimilarity', () => {
  it('AC-90 lower-cases, splits on non-letters/digits, drops short tokens and stop-words, deduplicates', () => {
    // 'in' (2 chars) is dropped; the rest is lower-cased
    expect([...titleTokens('Hardcoded Stripe secret key in commit')].sort()).toEqual(
      ['commit', 'hardcoded', 'key', 'secret', 'stripe'],
    );
    // punctuation separates tokens, digits count, duplicates collapse, 3 chars is kept
    expect([...titleTokens('Retry-After: 429, retry RETRY abc ab')].sort()).toEqual(['429', 'abc', 'after', 'retry']);
    // every fixed stop-word is dropped
    expect(titleTokens('the and for with from into that this are was has have not').size).toBe(0);
    // a word that merely starts with a stop-word is kept
    expect(titleTokens('there').has('there')).toBe(true);
    // unicode letters are lower-cased and kept
    expect([...titleTokens('Über Größe')].sort()).toEqual(['größe', 'über']);
  });

  it('AC-90 similarity is "no match" (null) when either token set is empty', () => {
    // a title of only short tokens / stop-words has an empty set
    expect(titleSimilarity('is it ok', T_ABC)).toBeNull();
    // the same on the other side
    expect(titleSimilarity(T_ABC, 'the and for')).toBeNull();
    // even two identical empty titles do not match
    expect(titleSimilarity('is it ok', 'is it ok')).toBeNull();
  });

  it('AC-91 AC-139 Jaccard values: exactly 0.5, below 0.5, identical, disjoint', () => {
    // {alpha,bravo,charlie} vs {bravo,charlie,delta}: 2 shared of 4 total
    expect(titleSimilarity(T_ABC, T_BCD)).toBe(0.5);
    // 4 shared of 9 total is 0.444 (below the threshold)
    expect(
      titleSimilarity('alpha bravo charlie delta golf hotel', 'alpha bravo charlie delta india juliet kilo'),
    ).toBeCloseTo(4 / 9, 10);
    // identical sets
    expect(titleSimilarity(T_ABC, 'Charlie, BRAVO alpha!')).toBe(1);
    // nothing shared
    expect(titleSimilarity(T_ABC, 'delta echo foxtrot')).toBe(0);
  });
});

describe('groupFindings: matching and complete-link', () => {
  it('AC-27 findings with a similar title on overlapping lines of one file form one group', () => {
    const a = f('A', { title: 'Retry-After header omitted on 429', start_line: 10, end_line: 20 });
    const b = f('B', { title: 'Missing Retry-After header on 429 response', start_line: 15, end_line: 25 });
    const out = groupFindings({ runs: [run('r1', 'done', [a]), run('r2', 'done', [b])] });
    // one group holds both findings
    expect(out.groups).toHaveLength(1);
    expect(members(out.groups[0]!)).toEqual(['A', 'B']);
    // nothing is left ungrouped
    expect(out.ungrouped_finding_ids).toEqual([]);
  });

  it('AC-27 findings on non-overlapping ranges or in different files are not grouped', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { start_line: 10, end_line: 20 }), f('C', { file: 'src/other.ts' })]),
        run('r2', 'done', [f('B', { start_line: 21, end_line: 30 }), f('D', { file: 'src/a.ts', start_line: 10, end_line: 20 })]),
      ],
    });
    // A+D overlap in src/a.ts and match; B starts one line after A ends; C is in another file
    const sets = out.groups.map(members).sort((x, y) => x.join().localeCompare(y.join()));
    expect(sets).toEqual([['A', 'D'], ['B'], ['C']]);
  });

  it('AC-27 AC-138 A~B, B~C but A not~C gives {A,B} and {C}', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { title: T_ABC, start_line: 10 })]),
        run('r2', 'done', [f('B', { title: T_BCD, start_line: 11 })]),
        run('r3', 'done', [f('C', { title: T_CDE, start_line: 12 })]),
      ],
    });
    // two groups: the chain is cut because C does not match A
    expect(out.groups).toHaveLength(2);
    // the first group is {A, B}, the second {C}
    expect(members(out.groups[0]!)).toEqual(['A', 'B']);
    expect(members(out.groups[1]!)).toEqual(['C']);
  });

  it('AC-27 in a chain A~B~C~D every group is pairwise matching (complete-link)', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { title: T_ABC, start_line: 10 })]),
        run('r2', 'done', [f('B', { title: T_BCD, start_line: 11 })]),
        run('r3', 'done', [f('C', { title: T_CDE, start_line: 12 })]),
        run('r4', 'done', [f('D', { title: T_DEF, start_line: 13 })]),
      ],
    });
    // greedy complete-link: A joins B; C cannot join {A,B} so it opens a group that D joins
    expect(out.groups.map(members)).toEqual([['A', 'B'], ['C', 'D']]);
  });

  it('AC-88 differently spelled paths of the same file group together, a different case does not', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { file: './src/a.ts' })]),
        run('r2', 'done', [f('B', { file: 'src//a.ts' })]),
        run('r3', 'done', [f('C', { file: 'src\\a.ts' })]),
        run('r4', 'done', [f('D', { file: 'Src/a.ts' })]),
      ],
    });
    const byFile = Object.fromEntries(out.groups.map((g) => [g.file, members(g)]));
    // A, B and C are the same file after normalization (reported as src/a.ts); D has a different case
    expect(byFile).toEqual({ 'src/a.ts': ['A', 'B', 'C'], 'Src/a.ts': ['D'] });
  });

  it('AC-89 findings with an invalid path or range are left out of every group and listed as ungrouped', () => {
    const bad = [
      f('p-empty', { file: '' }),
      f('p-dotdot', { file: '../x.ts' }),
      f('p-drive', { file: 'C:\\x.ts' }),
      f('r-reversed', { start_line: 20, end_line: 10 }),
      f('r-zero', { start_line: 0, end_line: 5 }),
    ];
    const good = f('G', { start_line: 10, end_line: 20 });
    const out = groupFindings({ runs: [run('r1', 'done', [...bad, good]), run('r2', 'done', [f('H')])] });
    // every invalid finding is reported as ungrouped
    expect([...out.ungrouped_finding_ids].sort()).toEqual(['p-dotdot', 'p-drive', 'p-empty', 'r-reversed', 'r-zero']);
    // none of them is a member of any group
    const grouped = out.groups.flatMap(members);
    expect(grouped.filter((id) => id.startsWith('p-') || id.startsWith('r-'))).toEqual([]);
    // the valid pair is still grouped
    expect(out.groups.map(members)).toEqual([['G', 'H']]);
  });

  it('AC-89 a one-line range [n,n] is valid', () => {
    const out = groupFindings({ runs: [run('r1', 'done', [f('A', { start_line: 7, end_line: 7 })]), run('r2', 'done', [])] });
    // valid, so grouped and not ungrouped
    expect(out.ungrouped_finding_ids).toEqual([]);
    expect(out.groups.map(members)).toEqual([['A']]);
  });

  it('AC-90 two findings whose titles tokenize to nothing never match', () => {
    const out = groupFindings({
      runs: [run('r1', 'done', [f('A', { title: 'is it ok' })]), run('r2', 'done', [f('B', { title: 'is it ok' })])],
    });
    // identical but empty-token titles stay in separate groups
    expect(out.groups.map(members)).toEqual([['A'], ['B']]);
  });

  it('AC-91 a title Jaccard of exactly 0.5 matches', () => {
    const out = groupFindings({
      runs: [run('r1', 'done', [f('A', { title: T_ABC })]), run('r2', 'done', [f('B', { title: T_BCD })])],
    });
    // the threshold is inclusive
    expect(out.groups.map(members)).toEqual([['A', 'B']]);
  });

  it('AC-91 AC-139 a title Jaccard just below 0.5 (4/9) does not match', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { title: 'alpha bravo charlie delta golf hotel' })]),
        run('r2', 'done', [f('B', { title: 'alpha bravo charlie delta india juliet kilo' })]),
      ],
    });
    // below the threshold: two groups
    expect(out.groups.map(members)).toEqual([['A'], ['B']]);
  });

  it('AC-91 ranges touching at exactly one line overlap; ranges one line apart do not', () => {
    const touching = groupFindings({
      runs: [run('r1', 'done', [f('A', { start_line: 5, end_line: 5 })]), run('r2', 'done', [f('B', { start_line: 5, end_line: 9 })])],
    });
    // [5,5] and [5,9] share line 5
    expect(touching.groups.map(members)).toEqual([['A', 'B']]);
    const apart = groupFindings({
      runs: [run('r1', 'done', [f('A', { start_line: 5, end_line: 5 })]), run('r2', 'done', [f('B', { start_line: 6, end_line: 9 })])],
    });
    // [5,5] and [6,9] share no line
    expect(apart.groups.map(members)).toEqual([['A'], ['B']]);
  });

  it('AC-92 two unrelated security titles on the same lines land in different groups', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A', { category: 'security', title: 'Hardcoded Stripe secret key in commit' })]),
        run('r2', 'done', [f('B', { category: 'security', title: 'SQL injection via unsanitized id' })]),
      ],
    });
    // same category is not a match condition
    expect(out.groups.map(members)).toEqual([['A'], ['B']]);
  });

  it('AC-140 findings of runs that are not done never enter a group', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A')]),
        run('r2', 'failed', [f('B')]),
        run('r3', 'running', [f('C')]),
      ],
    });
    // B (failed run) and C (running run) never enter a group
    expect(out.groups.map(members)).toEqual([['A']]);
  });
});

describe('groupFindings: takes', () => {
  it('AC-28 every linked run has exactly one take per group, keyed by run_id', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A')]),
        run('r2', 'done', []),
        run('r3', 'failed'),
      ],
    });
    // one group, one take per run
    expect(out.groups).toHaveLength(1);
    expect(out.groups[0]!.takes.map((t) => t.run_id).sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('AC-28 AC-87 two runs of deleted agents (null agent id and name) keep two distinct takes', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A')], { id: null, name: null }),
        run('r2', 'done', [f('B')], { id: null, name: null }),
      ],
    });
    const takes = out.groups[0]!.takes;
    // identity is the run id, not the agent
    expect(takes.map((t) => t.run_id).sort()).toEqual(['r1', 'r2']);
    // each take points only at its own run's finding
    expect(takeOf(out.groups[0]!, 'r1').finding_ids).toEqual(['A']);
    expect(takeOf(out.groups[0]!, 'r2').finding_ids).toEqual(['B']);
  });

  it('AC-28 a flagged take lists all of the run\'s findings in the group, with the representative severity/category', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [
          f('A1', { severity: 'WARNING', category: 'perf', start_line: 10 }),
          f('A2', { severity: 'CRITICAL', category: 'security', start_line: 11 }),
        ]),
        run('r2', 'done', [f('B', { start_line: 12 })]),
      ],
    });
    const g = out.groups[0]!;
    // both of r1's findings are in the take
    expect([...takeOf(g, 'r1').finding_ids].sort()).toEqual(['A1', 'A2']);
    // the representative is the highest severity
    expect(takeOf(g, 'r1').severity).toBe('CRITICAL');
    expect(takeOf(g, 'r1').category).toBe('security');
  });

  it('AC-29 queued and running runs get the take pending', () => {
    const out = groupFindings({
      runs: [run('r1', 'done', [f('A')]), run('r2', 'queued'), run('r3', 'running')],
    });
    const g = out.groups[0]!;
    // not-yet-finished runs are pending, never did_not_flag
    expect(takeOf(g, 'r2').state).toBe('pending');
    expect(takeOf(g, 'r3').state).toBe('pending');
    // the run that flagged is flagged
    expect(takeOf(g, 'r1').state).toBe('flagged');
  });

  it('AC-142 a failed run gets the take failed and a cancelled run the take cancelled', () => {
    const out = groupFindings({
      runs: [run('r1', 'done', [f('A')]), run('r2', 'failed'), run('r3', 'cancelled')],
    });
    const g = out.groups[0]!;
    // the take mirrors the run status
    expect(takeOf(g, 'r2').state).toBe('failed');
    expect(takeOf(g, 'r3').state).toBe('cancelled');
  });

  it('AC-140 did_not_flag is assigned only to done runs', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('A')]),
        run('r2', 'done'),
        run('r3', 'running'),
        run('r4', 'failed'),
        run('r5', 'cancelled'),
        run('r6', 'queued'),
      ],
    });
    const states = Object.fromEntries(out.groups[0]!.takes.map((t) => [t.run_id, t.state]));
    // a done run without a finding did not flag
    expect(states['r2']).toBe('did_not_flag');
    // running, failed, cancelled and queued runs are never did_not_flag
    expect(['r3', 'r4', 'r5', 'r6'].map((r) => states[r])).toEqual(['pending', 'failed', 'cancelled', 'pending']);
  });

  it('AC-141 a group with a pending take is pending, a group without one is not', () => {
    const withPending = groupFindings({ runs: [run('r1', 'done', [f('A')]), run('r2', 'running')] });
    // one pending take makes the group pending
    expect(withPending.groups[0]!.pending).toBe(true);
    const settled = groupFindings({ runs: [run('r1', 'done', [f('A')]), run('r2', 'done'), run('r3', 'failed')] });
    // no pending take → not pending
    expect(settled.groups[0]!.pending).toBe(false);
  });

  it('AC-28 takes carry the run\'s agent id and name', () => {
    const out = groupFindings({ runs: [run('r1', 'done', [f('A')], { id: 'ag-1', name: 'Security' })] });
    // labels are copied from the input run
    expect(takeOf(out.groups[0]!, 'r1')).toMatchObject({ agent_id: 'ag-1', agent_name: 'Security' });
  });
});

describe('groupFindings: kind and conflict reasons', () => {
  const pair = (a: FOpts, b: FOpts, extraRuns: ReturnType<typeof run>[] = []) =>
    groupFindings({
      runs: [run('r1', 'done', [f('A', { start_line: 10, ...a })]), run('r2', 'done', [f('B', { start_line: 11, ...b })]), ...extraRuns],
    }).groups[0]!;

  it('AC-30 AC-143 a severity-only difference is a conflict with reason severity', () => {
    const g = pair({ severity: 'CRITICAL' }, { severity: 'SUGGESTION' });
    // two flagged takes that differ in severity
    expect(g.kind).toBe('conflict');
    expect(g.conflict_reasons).toEqual(['severity']);
  });

  it('AC-30 AC-143 a category-only difference is a conflict with reason category', () => {
    const g = pair({ category: 'security' }, { category: 'perf' });
    // two flagged takes that differ in category
    expect(g.kind).toBe('conflict');
    expect(g.conflict_reasons).toEqual(['category']);
  });

  it('AC-143 both differences list both reasons', () => {
    const g = pair({ severity: 'CRITICAL', category: 'security' }, { severity: 'WARNING', category: 'perf' });
    // each differing dimension is listed
    expect(g.kind).toBe('conflict');
    expect([...g.conflict_reasons].sort()).toEqual(['category', 'severity']);
  });

  it('AC-30 equal severity and category is not a conflict, and conflict_reasons is empty', () => {
    const g = pair({}, {});
    // identical stance → agreement
    expect(g.kind).toBe('agreement');
    expect(g.conflict_reasons).toEqual([]);
  });

  it('AC-30 a single flagged take is never a conflict even when another run did not flag', () => {
    const g = groupFindings({ runs: [run('r1', 'done', [f('A', { severity: 'CRITICAL' })]), run('r2', 'done')] }).groups[0]!;
    // absence of a finding is a coverage difference, not a conflict
    expect(g.kind).toBe('coverage_gap');
    expect(g.conflict_reasons).toEqual([]);
  });

  it('AC-30 a severity conflict stays a conflict when a third run did not flag', () => {
    const g = pair({ severity: 'CRITICAL' }, { severity: 'WARNING' }, [run('r3', 'done')]);
    // the deterministic disagreement wins over the coverage difference
    expect(g.kind).toBe('conflict');
  });

  it('AC-31 flagged by some and not flagged by others (same stance) is a coverage_gap', () => {
    const g = pair({}, {}, [run('r3', 'done')]);
    // two flagged identically + one did_not_flag
    expect(g.kind).toBe('coverage_gap');
  });

  it('AC-31 a group with a flagged take and only pending/failed others is an agreement', () => {
    const g = groupFindings({ runs: [run('r1', 'done', [f('A')]), run('r2', 'running'), run('r3', 'failed')] }).groups[0]!;
    // no did_not_flag take → not a coverage gap
    expect(g.kind).toBe('agreement');
    // but the group is still pending
    expect(g.pending).toBe(true);
  });
});

describe('groupFindings: identity, span, representative', () => {
  const trio = (b: FOpts, c: FOpts) =>
    groupFindings({
      runs: [
        run('r1', 'done', [f('F1', { severity: 'WARNING', title: 'alpha bravo charlie', start_line: 10, end_line: 15 })]),
        run('r2', 'done', [f('F2', { severity: 'CRITICAL', title: 'alpha bravo charlie delta', start_line: 12, end_line: 20, ...b })]),
        run('r3', 'done', [f('F3', { severity: 'SUGGESTION', title: 'alpha bravo charlie echo', start_line: 14, end_line: 25, ...c })]),
      ],
    });

  it('AC-112 id is the first member in sort order, span is min start / max end, title is the highest-severity member', () => {
    const out = trio({}, {});
    // all three match each other and overlap pairwise → one group
    expect(out.groups).toHaveLength(1);
    const g = out.groups[0]!;
    // first member in sort order (lowest start_line)
    expect(g.id).toBe('F1');
    // span of the members
    expect([g.start_line, g.end_line]).toEqual([10, 25]);
    // title of the CRITICAL member
    expect(g.title).toBe('alpha bravo charlie delta');
  });

  it('AC-112 among equal severities the representative title is the earliest in sort order', () => {
    const out = trio({ severity: 'CRITICAL' }, { severity: 'CRITICAL', title: 'alpha bravo charlie echo' });
    // F2 and F3 are both CRITICAL; F2 sorts first
    expect(out.groups[0]!.title).toBe('alpha bravo charlie delta');
  });

  it('AC-112 sort order breaks start_line ties by end_line, then run position, then finding id', () => {
    const out = groupFindings({
      runs: [
        run('r1', 'done', [f('Z', { start_line: 10, end_line: 20 })]),
        run('r2', 'done', [f('A', { start_line: 10, end_line: 20 })]),
        run('r3', 'done', [f('M', { start_line: 11, end_line: 12 })]),
      ],
    });
    // Z and A tie on range; run r1 precedes r2, so Z is first (not A, although 'A' < 'Z'); M starts later
    expect(out.groups[0]!.id).toBe('Z');
    expect(out.groups[0]!.title).toBe(T_ABC);
    // with equal range and run position the finding id decides
    const sameRun = groupFindings({
      runs: [run('r1', 'done', [f('b2', { start_line: 10, end_line: 20 }), f('a1', { start_line: 10, end_line: 20 })])],
    });
    expect(sameRun.groups[0]!.id).toBe('a1');
  });

  it('AC-144 groups reference findings only by their original ids, each finding exactly once', () => {
    const input = [
      run('r1', 'done', [f('A', { start_line: 10 }), f('X', { file: 'src/x.ts' }), f('bad', { file: '../no' })]),
      run('r2', 'done', [f('B', { start_line: 11 }), f('Y', { file: 'src/x.ts' })]),
    ];
    const out = groupFindings({ runs: input });
    const inputIds = input.flatMap((r) => r.findings.map((x) => x.id)).sort();
    const outputIds = [...out.groups.flatMap(members), ...out.ungrouped_finding_ids].sort();
    // the output holds exactly the input ids: no copies, no new ids, no duplicates, nothing lost
    expect(outputIds).toEqual(inputIds);
  });

  it('AC-144 the grouping does not mutate the input findings', () => {
    const a = f('A');
    const snapshot = JSON.stringify(a);
    groupFindings({ runs: [run('r1', 'done', [a]), run('r2', 'done', [f('B')])] });
    // findings are never changed, merged or deleted
    expect(JSON.stringify(a)).toBe(snapshot);
  });
});

describe('groupFindings: determinism and output order', () => {
  /** p1 / p2 are index permutations of run r1's five and run r2's three findings. */
  function scenarioRuns(p1: number[], p2: number[]) {
    const r1 = [
      f('a-agree', { file: 'a.ts', severity: 'WARNING' as Severity, start_line: 1, end_line: 5 }),
      f('z-conf', { file: 'z.ts', severity: 'CRITICAL' as Severity, start_line: 1, end_line: 5 }),
      f('m-gap', { file: 'm.ts', start_line: 1, end_line: 5 }),
      f('b-conf', { file: 'b.ts', severity: 'CRITICAL' as Severity, start_line: 3, end_line: 9 }),
      f('bad', { file: '' }),
    ];
    const r2 = [
      f('a-agree-2', { file: 'a.ts', severity: 'WARNING' as Severity, start_line: 2, end_line: 6 }),
      f('z-conf-2', { file: 'z.ts', severity: 'SUGGESTION' as Severity, start_line: 2, end_line: 6 }),
      f('b-conf-2', { file: 'b.ts', severity: 'SUGGESTION' as Severity, start_line: 4, end_line: 8 }),
    ];
    return [run('r1', 'done', p1.map((i) => r1[i]!)), run('r2', 'done', p2.map((i) => r2[i]!))];
  }

  it('AC-37 NFR-4 the same findings in three different input orders give identical output', () => {
    const base = groupFindings({ runs: scenarioRuns([0, 1, 2, 3, 4], [0, 1, 2]) });
    // reversed
    expect(groupFindings({ runs: scenarioRuns([4, 3, 2, 1, 0], [2, 1, 0]) })).toEqual(base);
    // rotated
    expect(groupFindings({ runs: scenarioRuns([2, 3, 4, 0, 1], [1, 2, 0]) })).toEqual(base);
    // shuffled
    expect(groupFindings({ runs: scenarioRuns([3, 0, 4, 2, 1], [2, 0, 1]) })).toEqual(base);
    // and a second call on equal input is deep-equal (pure)
    expect(groupFindings({ runs: scenarioRuns([0, 1, 2, 3, 4], [0, 1, 2]) })).toEqual(base);
  });

  it('AC-37 groups come out as conflicts, then coverage gaps, then agreements; by path within a kind', () => {
    const out = groupFindings({ runs: scenarioRuns([0, 1, 2, 3, 4], [0, 1, 2]) });
    // kinds in the documented order
    expect(out.groups.map((g) => g.kind)).toEqual(['conflict', 'conflict', 'coverage_gap', 'agreement']);
    // within conflicts: b.ts before z.ts; then the m.ts gap, then the a.ts agreement
    expect(out.groups.map((g) => g.file)).toEqual(['b.ts', 'z.ts', 'm.ts', 'a.ts']);
    // the invalid-path finding is reported separately
    expect(out.ungrouped_finding_ids).toEqual(['bad']);
  });
});
