import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * AC-45 (final gate, run at G6 after the paid run; excluded from verify:l06).
 * Report format the sensitivity script must write: a markdown table whose header
 * has Recall | Precision | Grounding pass rate and one row per variant whose first
 * cell is `baseline`, `changed`, `bad` (and `baseline 2` when the run was inconclusive).
 */

const REPORT = join(__dirname, '../../specs/eval-pipeline/sensitivity-report.md');
type Metrics = { recall: number | null; precision: number | null; grounding: number | null };

function num(cell: string): number | null {
  const t = cell.trim();
  if (!/\d/.test(t)) return null;
  const v = parseFloat(t.replace('%', ''));
  return t.includes('%') ? v / 100 : v;
}

export function parseReport(md: string): Record<string, Metrics> {
  const rows: Record<string, Metrics> = {};
  const lines = md.split('\n').filter((l) => l.trim().startsWith('|'));
  const header = lines.find((l) => /recall/i.test(l) && /precision/i.test(l) && /grounding/i.test(l));
  if (!header) return rows;
  const cols = header.split('|').map((c) => c.trim().toLowerCase());
  const at = (re: RegExp) => cols.findIndex((c) => re.test(c));
  const [ir, ip, ig] = [at(/recall/), at(/precision/), at(/grounding/)];
  for (const l of lines) {
    const cells = l.split('|').map((c) => c.trim());
    const key = cells[1]?.toLowerCase().replace(/\*/g, '');
    if (!key || !/^(baseline|changed|bad)/.test(key)) continue;
    rows[key] = { recall: num(cells[ir] ?? ''), precision: num(cells[ip] ?? ''), grounding: num(cells[ig] ?? '') };
  }
  return rows;
}

const NAMES: (keyof Metrics)[] = ['recall', 'precision', 'grounding'];

/** Bad prompt below baseline on >= 1 metric (beyond baseline noise); changed prompt differs on >= 1. */
export function judge(rows: Record<string, Metrics>): { badLower: boolean; changedMoves: boolean } {
  const base = rows['baseline']!;
  const second = rows['baseline 2'];
  const noise = (m: keyof Metrics) =>
    second && base[m] != null && second[m] != null ? Math.abs(base[m]! - second[m]!) : 0;
  const badLower = NAMES.some((m) => base[m] != null && rows['bad']![m] != null && base[m]! - rows['bad']![m]! > noise(m));
  const changedMoves = NAMES.some((m) => rows['changed']![m] !== base[m]);
  return { badLower, changedMoves };
}

const TABLE = (rows: string[]) =>
  ['| Variant | Recall | Precision | Grounding pass rate |', '|---|---|---|---|', ...rows].join('\n');

describe('AC-45 report judge (self-test)', () => {
  it('AC-45 reads percent and decimal cells and treats "—" as null', () => {
    const rows = parseReport(TABLE(['| baseline | 80% | 0.9 | — |']));
    // percent becomes a fraction, decimal stays, dash is null
    expect(rows['baseline']).toEqual({ recall: 0.8, precision: 0.9, grounding: null });
  });

  it('AC-45 accepts a bad prompt lower on one metric and a changed prompt that moved', () => {
    const rows = parseReport(TABLE(['| baseline | 80% | 90% | 95% |', '| changed | 82% | 90% | 95% |', '| bad | 40% | 90% | 95% |']));
    // bad is lower on recall, changed differs on recall
    expect(judge(rows)).toEqual({ badLower: true, changedMoves: true });
  });

  it('AC-45 rejects a bad prompt that is not lower than baseline and a changed prompt that equals it', () => {
    const rows = parseReport(TABLE(['| baseline | 80% | 90% | 95% |', '| changed | 80% | 90% | 95% |', '| bad | 80% | 91% | 95% |']));
    // nothing dropped, nothing moved
    expect(judge(rows)).toEqual({ badLower: false, changedMoves: false });
  });

  it('AC-45 requires the drop to exceed the baseline run-to-run difference when a second baseline exists', () => {
    const noisy = parseReport(
      TABLE(['| baseline | 80% | 90% | 95% |', '| baseline 2 | 76% | 90% | 95% |', '| changed | 81% | 90% | 95% |', '| bad | 78% | 90% | 95% |']),
    );
    // bad is 2 points under baseline but baseline itself moved 4 points between runs
    expect(judge(noisy).badLower).toBe(false);
  });
});

describe('AC-45 recorded sensitivity report', () => {
  it('AC-45 exists and shows the bad prompt below baseline and the changed prompt moving a metric', () => {
    // the paid run was recorded
    expect(existsSync(REPORT)).toBe(true);
    const rows = parseReport(readFileSync(REPORT, 'utf8'));
    // all three variants are present
    expect(Object.keys(rows)).toEqual(expect.arrayContaining(['baseline', 'changed', 'bad']));
    const verdict = judge(rows);
    // the deliberately bad prompt scores lower than baseline on at least one metric
    expect(verdict.badLower).toBe(true);
    // the changed prompt moves at least one metric
    expect(verdict.changedMoves).toBe(true);
  });
});
