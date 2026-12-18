import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Expectation } from '@devdigest/shared';
import {
  aggregateRun,
  normalizePath,
  rangesOverlap,
  scoreCase,
  type ScorableFinding,
} from '../src/modules/eval/domain/scoring.js';

/**
 * Deterministic scorer (spec AC-23 … AC-29). Expected values are hand-checked
 * from the spec's matching, tie-break and metric rules, never from the code.
 */

const must = (file: string, start: number, end?: number): Expectation => ({
  expect: 'must_find',
  file,
  start_line: start,
  ...(end === undefined ? {} : { end_line: end }),
});
const mustNot = (file: string, start: number, end?: number): Expectation => ({
  expect: 'must_not_flag',
  file,
  start_line: start,
  ...(end === undefined ? {} : { end_line: end }),
});
const fnd = (file: string, start: number, end = start): ScorableFinding => ({
  file,
  start_line: start,
  end_line: end,
});

describe('AC-23 match = same normalised file + overlapping inclusive ranges', () => {
  it('AC-23 strips one leading a/, b/ or ./ and nothing else', () => {
    // each diff prefix is removed
    expect(normalizePath('a/src/x.ts')).toBe('src/x.ts');
    expect(normalizePath('b/src/x.ts')).toBe('src/x.ts');
    expect(normalizePath('./src/x.ts')).toBe('src/x.ts');
    // a path without a diff prefix is unchanged, even when it merely starts with 'a' or 'b'
    expect(normalizePath('src/x.ts')).toBe('src/x.ts');
    expect(normalizePath('abc/x.ts')).toBe('abc/x.ts');
    expect(normalizePath('a.ts')).toBe('a.ts');
    // an 'a/' segment deeper in the path is not a prefix
    expect(normalizePath('src/a/x.ts')).toBe('src/a/x.ts');
  });

  it('AC-23 treats ranges sharing exactly one line as overlapping (inclusive)', () => {
    // 5-10 and 10-12 share line 10
    expect(rangesOverlap({ start_line: 5, end_line: 10 }, { start_line: 10, end_line: 12 })).toBe(true);
    // 5-9 and 10-12 are adjacent but share no line
    expect(rangesOverlap({ start_line: 5, end_line: 9 }, { start_line: 10, end_line: 12 })).toBe(false);
    // containment overlaps, in both argument orders
    expect(rangesOverlap({ start_line: 1, end_line: 20 }, { start_line: 5, end_line: 6 })).toBe(true);
    expect(rangesOverlap({ start_line: 5, end_line: 6 }, { start_line: 1, end_line: 20 })).toBe(true);
  });

  it('AC-23 EC-7 matches a finding whose path differs only by a/ b/ ./ prefix', () => {
    for (const prefix of ['a/', 'b/', './']) {
      const s = scoreCase([must('src/x.ts', 10)], [fnd(`${prefix}src/x.ts`, 10)]);
      // the prefixed path still pairs with the expectation
      expect(s.tp).toBe(1);
      // nothing is left over
      expect(s.fp + s.fn).toBe(0);
    }
  });

  it('AC-23 does not match a different file or a range one line outside', () => {
    const otherFile = scoreCase([must('src/x.ts', 10)], [fnd('src/y.ts', 10)]);
    // a different file is one FP and one FN
    expect([otherFile.tp, otherFile.fp, otherFile.fn]).toEqual([0, 1, 1]);
    const outside = scoreCase([must('src/x.ts', 5, 10)], [fnd('src/x.ts', 11, 12)]);
    // lines 11-12 are just past 5-10
    expect([outside.tp, outside.fp, outside.fn]).toEqual([0, 1, 1]);
    const boundary = scoreCase([must('src/x.ts', 5, 10)], [fnd('src/x.ts', 10, 12)]);
    // line 10 is shared, so it matches
    expect([boundary.tp, boundary.fp, boundary.fn]).toEqual([1, 0, 0]);
  });

  it('AC-23 treats an expectation without end_line as a single line', () => {
    // start_line 7 only matches a finding that covers line 7
    expect(scoreCase([must('f.ts', 7)], [fnd('f.ts', 7)]).tp).toBe(1);
    // a finding on line 8 does not touch line 7
    expect(scoreCase([must('f.ts', 7)], [fnd('f.ts', 8)]).tp).toBe(0);
  });
});

describe('AC-24 maximum-cardinality, deterministic pairing', () => {
  it('AC-24 finds the maximum matching where a greedy pick would lose a pair', () => {
    // E0 spans 1-10; E1 spans 1-2. A (idx 0) covers 1-10 and fits both; B (idx 1) covers 9-10 and fits only E0.
    const s = scoreCase(
      [must('f.ts', 1, 10), must('f.ts', 1, 2)],
      [fnd('f.ts', 1, 10), fnd('f.ts', 9, 10)],
    );
    // greedy (E0 takes A) would leave E1 unpaired; the maximum matching pairs both
    expect([s.tp, s.fp, s.fn]).toEqual([2, 0, 0]);
    // E0 ends up with B (finding 1) and E1 with A (finding 0)
    expect(s.pairs).toEqual([
      { expectation_index: 0, finding_index: 1 },
      { expectation_index: 1, finding_index: 0 },
    ]);
  });

  it('AC-24 prefers the larger overlap, then smaller start_line, then smaller end_line, then earlier index', () => {
    // overlap length wins: 4-8 overlaps expectation 1-10 by 5 lines, 1-2 by 2
    const byOverlap = scoreCase([must('f.ts', 1, 10)], [fnd('f.ts', 1, 2), fnd('f.ts', 4, 8)]);
    expect(byOverlap.pairs).toEqual([{ expectation_index: 0, finding_index: 1 }]);
    // equal overlap (2 lines): the smaller start_line wins even though it comes second
    const byStart = scoreCase([must('f.ts', 1, 10)], [fnd('f.ts', 5, 6), fnd('f.ts', 1, 2)]);
    expect(byStart.pairs).toEqual([{ expectation_index: 0, finding_index: 1 }]);
    // equal overlap and start (expectation 1-3 clips both): the smaller end_line wins
    const byEnd = scoreCase([must('f.ts', 1, 3)], [fnd('f.ts', 1, 9), fnd('f.ts', 1, 3)]);
    expect(byEnd.pairs).toEqual([{ expectation_index: 0, finding_index: 1 }]);
    // identical findings: the earlier position in the engine output wins
    const byIndex = scoreCase([must('f.ts', 3, 4)], [fnd('f.ts', 3, 4), fnd('f.ts', 3, 4)]);
    expect(byIndex.pairs).toEqual([{ expectation_index: 0, finding_index: 0 }]);
  });

  it('AC-24 EC-4 pairs one finding per expectation and counts the other overlapping finding as one FP', () => {
    const s = scoreCase([must('f.ts', 5, 6)], [fnd('f.ts', 5), fnd('f.ts', 6)]);
    // one TP, exactly one FP, nothing missed
    expect([s.tp, s.fp, s.fn]).toEqual([1, 1, 0]);
    // the earlier finding (index 0) is paired by the index tie-break
    expect(s.pairs).toEqual([{ expectation_index: 0, finding_index: 0 }]);
  });

  it('AC-24 EC-5 gives a finding spanning two expectations to the first in array order', () => {
    const s = scoreCase([must('f.ts', 1, 2), must('f.ts', 5, 6)], [fnd('f.ts', 1, 6)]);
    // the first expectation takes the only finding, the second is a false negative
    expect([s.tp, s.fp, s.fn]).toEqual([1, 0, 1]);
    expect(s.pairs).toEqual([{ expectation_index: 0, finding_index: 0 }]);
    // the unpaired expectation is reported by its index
    expect(s.missed).toEqual([1]);
  });

  it('AC-24 EC-1 reports every must_find as FN when the agent returns nothing', () => {
    const s = scoreCase([must('f.ts', 1), must('f.ts', 9)], []);
    // two misses, no TP, no FP
    expect([s.tp, s.fp, s.fn]).toEqual([0, 0, 2]);
  });

  it('AC-24 keeps TP / FP / FN totals identical for every ordering of the findings', () => {
    const expectations = [must('f.ts', 1, 10), must('f.ts', 1, 2), must('g.ts', 4)];
    const findings = [fnd('f.ts', 1, 10), fnd('f.ts', 9, 10), fnd('h.ts', 3)];
    const perms: number[][] = [
      [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
    ];
    const totals = perms.map((p) => {
      const s = scoreCase(expectations, p.map((i) => findings[i]!));
      return [s.tp, s.fp, s.fn];
    });
    // 2 pairs on f.ts, g.ts:4 missed, h.ts:3 is the only FP — for every ordering
    for (const t of totals) expect(t).toEqual([2, 1, 1]);
  });

  it('AC-24 lets two same-kind expectations overlap and pairs each finding only once', () => {
    const s = scoreCase([must('f.ts', 5), must('f.ts', 5)], [fnd('f.ts', 5)]);
    // one finding can fill only one of the two identical expectations
    expect([s.tp, s.fp, s.fn]).toEqual([1, 0, 1]);
  });
});

describe('AC-25 every unpaired finding is exactly one FP', () => {
  it('AC-25 counts each finding once: tp + fp equals the number of findings', () => {
    const findings = [fnd('f.ts', 1), fnd('f.ts', 1), fnd('f.ts', 40), fnd('z.ts', 2)];
    const s = scoreCase([must('f.ts', 1)], findings);
    // 1 pair; the duplicate and the two unrelated findings are FP
    expect([s.tp, s.fp, s.fn]).toEqual([1, 3, 0]);
    // no finding is counted in both buckets
    expect(s.tp + s.fp).toBe(findings.length);
    // every finding has exactly one outcome entry
    expect(s.findings.map((f) => f.finding_index).sort()).toEqual([0, 1, 2, 3]);
  });

  it('AC-25 EC-6 labels a finding on a must_not_flag range as one forbidden_hit FP', () => {
    const s = scoreCase([mustNot('f.ts', 10, 12)], [fnd('f.ts', 11)]);
    // exactly one FP and no TP
    expect([s.tp, s.fp, s.fn]).toEqual([0, 1, 0]);
    // the outcome carries the forbidden_hit label
    expect(s.findings).toEqual([
      { finding_index: 0, outcome: 'fp', forbidden_hit: true, expectation_index: null },
    ]);
  });

  it('AC-25 does not label an ordinary FP as forbidden_hit', () => {
    const s = scoreCase([mustNot('f.ts', 10, 12)], [fnd('f.ts', 50)]);
    // the finding is outside the forbidden range: plain FP
    expect(s.findings[0]).toMatchObject({ outcome: 'fp', forbidden_hit: false });
  });

  it('AC-25 never counts a must_not_flag expectation as FN or as expected', () => {
    const s = scoreCase([mustNot('f.ts', 10)], []);
    // nothing to miss, nothing reported, nothing expected
    expect([s.tp, s.fp, s.fn, s.expected, s.got]).toEqual([0, 0, 0, 0, 0]);
    // an empty-handed agent passes a case that only forbids things
    expect(s.pass).toBe(true);
  });

  it('AC-25 matches must_not_flag paths after normalisation', () => {
    const s = scoreCase([mustNot('src/x.ts', 3)], [fnd('b/src/x.ts', 3)]);
    // the b/ prefix is ignored, so the finding hits the forbidden range
    expect(s.findings[0]).toMatchObject({ outcome: 'fp', forbidden_hit: true });
  });

  it('AC-25 a forbidden-hit finding that also overlaps a must_find is one FP and leaves the expectation FN', () => {
    const s = scoreCase([must('f.ts', 10, 12), mustNot('f.ts', 11)], [fnd('f.ts', 10, 12)]);
    // the forbidden finding is never a TP: 1 FP, and the must_find stays unpaired
    expect([s.tp, s.fp, s.fn]).toEqual([0, 1, 1]);
    // it is labelled forbidden_hit and paired with nothing
    expect(s.findings[0]).toMatchObject({ outcome: 'fp', forbidden_hit: true, expectation_index: null });
    // the must_find (index 0) is reported missed
    expect(s.missed).toEqual([0]);
  });

  it('AC-25 another finding can still pair the expectation a forbidden-hit finding could not', () => {
    const s = scoreCase(
      [must('f.ts', 10, 12), mustNot('f.ts', 11)],
      [fnd('f.ts', 11), fnd('f.ts', 10)],
    );
    // finding 0 hits the forbidden line 11 (FP); finding 1 (line 10) is clear of it and pairs the must_find
    expect([s.tp, s.fp, s.fn]).toEqual([1, 1, 0]);
    // the pair is expectation 0 with finding 1
    expect(s.pairs).toEqual([{ expectation_index: 0, finding_index: 1 }]);
  });
});

describe('AC-26 micro-averaged recall and precision', () => {
  it('AC-26 sums TP / FP / FN over cases before dividing', () => {
    const c1 = scoreCase(
      [must('a.ts', 1), must('a.ts', 5), must('a.ts', 9)],
      [fnd('a.ts', 1), fnd('a.ts', 5)],
    ); // tp 2, fn 1
    const c2 = scoreCase([must('b.ts', 3)], [fnd('b.ts', 3), fnd('b.ts', 40)]); // tp 1, fp 1
    const m = aggregateRun([c1, c2], [{ kept: 2, dropped: 0 }, { kept: 2, dropped: 0 }]);
    // TP 3, FP 1, FN 1 in total
    expect([m.tp, m.fp, m.fn]).toEqual([3, 1, 1]);
    // recall = 3 / (3 + 1)
    expect(m.recall).toBe(0.75);
    // precision = 3 / (3 + 1)
    expect(m.precision).toBe(0.75);
  });

  it('AC-26 EC-2 gives null precision (not 0 or 1) when the agent never reports anything', () => {
    const s = scoreCase([must('a.ts', 1)], []);
    const m = aggregateRun([s], [{ kept: 0, dropped: 0 }]);
    // TP + FP = 0, so precision is undefined
    expect(m.precision).toBeNull();
    // recall is a real 0
    expect(m.recall).toBe(0);
  });

  it('AC-26 EC-3 gives null recall when the dataset has no must_find items', () => {
    const s = scoreCase([], [fnd('a.ts', 1)]);
    const m = aggregateRun([s], [{ kept: 1, dropped: 0 }]);
    // TP + FN = 0, so recall is undefined
    expect(m.recall).toBeNull();
    // the stray finding is a real FP: precision 0
    expect(m.precision).toBe(0);
  });

  it('AC-26 returns null for both metrics on an all-clean, all-silent run, and for no cases at all', () => {
    const clean = aggregateRun([scoreCase([], [])], [{ kept: 0, dropped: 0 }]);
    // nothing expected and nothing reported
    expect([clean.recall, clean.precision]).toEqual([null, null]);
    const none = aggregateRun([], []);
    // an empty run has no denominators either
    expect([none.recall, none.precision, none.grounding_pass_rate]).toEqual([null, null, null]);
  });
});

describe('AC-27 grounding pass rate and invalid citations', () => {
  it('AC-27 sums kept and dropped over cases: kept / (kept + dropped)', () => {
    const scores = [scoreCase([], []), scoreCase([], [])];
    const m = aggregateRun(scores, [{ kept: 3, dropped: 1 }, { kept: 1, dropped: 1 }]);
    // 4 kept of 6 findings
    expect(m.grounding_pass_rate).toBeCloseTo(4 / 6, 10);
    // invalid_citations is the total number dropped
    expect(m.invalid_citations).toBe(2);
  });

  it('AC-27 returns null when nothing was kept or dropped', () => {
    const m = aggregateRun([scoreCase([], [])], [{ kept: 0, dropped: 0 }]);
    // no findings at all: undefined, not 1
    expect(m.grounding_pass_rate).toBeNull();
    // and no invalid citations
    expect(m.invalid_citations).toBe(0);
  });

  it('AC-27 is 0 when every finding was dropped', () => {
    const m = aggregateRun([scoreCase([], [])], [{ kept: 0, dropped: 2 }]);
    // 0 of 2 survived grounding
    expect(m.grounding_pass_rate).toBe(0);
  });
});

describe('AC-28 case pass rule and stored counts', () => {
  it('AC-28 passes a case with no FN, no FP and no invalid citation', () => {
    const s = scoreCase([must('f.ts', 3)], [fnd('f.ts', 3)]);
    // perfect match
    expect(s.pass).toBe(true);
    // expected counts must_find items, got counts findings
    expect([s.expected, s.got, s.invalid_citations]).toEqual([1, 1, 0]);
  });

  it('AC-28 fails a case with a false negative', () => {
    // the expectation is not found
    expect(scoreCase([must('f.ts', 3)], []).pass).toBe(false);
  });

  it('AC-28 fails a case with a false positive', () => {
    // the extra finding on line 99 is an FP
    expect(scoreCase([must('f.ts', 3)], [fnd('f.ts', 3), fnd('f.ts', 99)]).pass).toBe(false);
  });

  it('AC-28 fails a case when grounding dropped a finding even though every expectation matched', () => {
    const s = scoreCase([must('f.ts', 3)], [fnd('f.ts', 3)], 1);
    // strict rule: invalid_citations > 0 fails the case
    expect(s.pass).toBe(false);
    // the count is stored on the score
    expect(s.invalid_citations).toBe(1);
  });

  it('AC-28 passes an empty case when the agent reports nothing', () => {
    const s = scoreCase([], []);
    // a clean diff with no findings is a pass
    expect(s.pass).toBe(true);
    // a clean diff with one finding is not
    expect(scoreCase([], [fnd('f.ts', 1)]).pass).toBe(false);
  });

  it('AC-28 counts passing cases in the run aggregate', () => {
    const pass = scoreCase([must('f.ts', 3)], [fnd('f.ts', 3)]);
    const fail = scoreCase([must('f.ts', 3)], []);
    const m = aggregateRun([pass, fail, pass], [{ kept: 1, dropped: 0 }, { kept: 0, dropped: 0 }, { kept: 1, dropped: 0 }]);
    // two of three cases pass
    expect([m.cases_passed, m.cases_total]).toEqual([2, 3]);
  });
});

describe('AC-29 pure and deterministic', () => {
  it('AC-29 returns identical output for identical input and does not mutate it', () => {
    const expectations = Object.freeze([Object.freeze(must('f.ts', 1, 10)), Object.freeze(mustNot('f.ts', 20))]) as Expectation[];
    const findings = Object.freeze([Object.freeze(fnd('f.ts', 2)), Object.freeze(fnd('f.ts', 20))]) as ScorableFinding[];
    const first = scoreCase(expectations, findings);
    const second = scoreCase(expectations, findings);
    // two calls on the same frozen input agree exactly
    expect(second).toEqual(first);
    // aggregation is equally repeatable
    expect(aggregateRun([first], [{ kept: 2, dropped: 0 }])).toEqual(
      aggregateRun([second], [{ kept: 2, dropped: 0 }]),
    );
  });

  const domainDir = join(__dirname, '../src/modules/eval/domain');
  const sources = readdirSync(domainDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ f, text: readFileSync(join(domainDir, f), 'utf8') }));

  it('AC-29 keeps the scoring module free of LLM, network, DB and randomness', () => {
    const scoring = readFileSync(join(domainDir, 'scoring.ts'), 'utf8');
    const imports = [...scoring.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    // only relative files of the domain or the shared contract types may be imported
    expect(imports.filter((i) => !(i!.startsWith('./') || i === '@devdigest/shared'))).toEqual([]);
    // no network, no clock, no randomness in the scorer
    expect(scoring).not.toMatch(/fetch\(|node:https?|node:net|Math\.random|randomUUID|randomBytes|Date\.now|new Date\(/);
  });

  it('AC-29 keeps every domain file free of adapter, db, platform, zod, drizzle, fastify and queue imports', () => {
    for (const { f, text } of sources) {
      // a forbidden import in any domain file would break purity
      expect(
        { f, hit: /from\s+['"](?:\.\.\/)+(?:adapters|db|platform)|from\s+['"](?:zod|drizzle-orm|fastify|p-queue)|fetch\(|node:http/.test(text) },
      ).toEqual({ f, hit: false });
    }
  });
});
