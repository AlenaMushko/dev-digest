import { describe, expect, it } from 'vitest';
import { ToolError } from '../src/core/errors.js';
import { renderFindingsText, selectReview, viewFindings } from '../src/core/findings-view.js';
import { FindingConcise, FindingFull, FindingMinimal, Pagination, Truncation } from '../src/core/schemas.js';
import { finding, review } from './support/fake-api.js';

const BUDGET = { concise: 8_000, full: 24_000 };
const pull = { head_sha: 'sha1' };

describe('selectReview', () => {
  const r1 = review({ id: 'r1', run_id: 'runA', created_at: '2026-01-01T00:00:00Z' });
  const r2 = review({ id: 'r2', run_id: 'runB', agent_id: 'ag2', agent_name: 'Perf', created_at: '2026-01-02T00:00:00Z' });
  const sum = review({ id: 's1', run_id: 'runC', kind: 'summary', created_at: '2026-01-09T00:00:00Z' });

  it('latest ignores summaries', () => {
    expect(selectReview([r1, r2, sum])!.id).toBe('r2');
  });
  it('latest is per agent when given; id breaks created_at ties', () => {
    expect(selectReview([r1, r2], { agentId: 'ag1' })!.id).toBe('r1');
    const t1 = review({ id: 'a', created_at: '2026-01-01T00:00:00Z' });
    const t2 = review({ id: 'b', created_at: '2026-01-01T00:00:00Z' });
    expect(selectReview([t1, t2])!.id).toBe('b');
  });
  it('run_id is exact: a newer foreign review never leaks, missing → null', () => {
    expect(selectReview([r1, r2], { runId: 'runA' })!.id).toBe('r1');
    expect(selectReview([r2], { runId: 'runA' })).toBeNull();
    expect(selectReview([r1, r2, sum], { runId: 'runC' })).toBeNull(); // a summary is not a candidate
  });
  it('run_id + other agent → run_agent_mismatch', () => {
    expect(() => selectReview([r1], { runId: 'runA', agentId: 'ag2' })).toThrow(ToolError);
    try {
      selectReview([r1], { runId: 'runA', agentId: 'ag2' });
    } catch (e) {
      expect((e as ToolError).code).toBe('run_agent_mismatch');
    }
  });
  it('empty → null', () => {
    expect(selectReview([])).toBeNull();
  });
});

describe('viewFindings', () => {
  const findings = [
    finding({ id: 'f5', severity: 'SUGGESTION', file: 'a.ts' }),
    finding({ id: 'f3', severity: 'WARNING', file: 'b.ts', start_line: 5 }),
    finding({ id: 'f4', severity: 'WARNING', file: 'b.ts', start_line: 5, end_line: 9 }),
    finding({ id: 'f2', severity: 'WARNING', file: 'a.ts', start_line: 9 }),
    finding({ id: 'f1', severity: 'CRITICAL', file: 'z.ts' }),
    finding({ id: 'f0', severity: 'WARNING', file: 'b.ts', start_line: 5 }),
  ];
  const rv = review({ id: 'r', findings });

  it('orders by severity, file, start_line, end_line, id', () => {
    const v = viewFindings(rv, pull, {}, BUDGET);
    expect(v.findings.map((f) => f.id)).toEqual(['f1', 'f2', 'f0', 'f3', 'f4', 'f5']);
  });

  it('filters by min_severity BEFORE paginating; total reflects the filter', () => {
    const v = viewFindings(rv, pull, { min_severity: 'WARNING', limit: 2 }, BUDGET);
    expect(v.pagination).toMatchObject({ total: 5, returned: 2, has_more: true, next_offset: 2 });
    expect(v.findings.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(viewFindings(rv, pull, { min_severity: 'CRITICAL' }, BUDGET).pagination.total).toBe(1);
  });

  it('pages are contiguous and cover every finding once', () => {
    const a = viewFindings(rv, pull, { limit: 4 }, BUDGET);
    const b = viewFindings(rv, pull, { limit: 4, offset: a.pagination.next_offset! }, BUDGET);
    expect([...a.findings, ...b.findings].map((f) => f.id)).toEqual(['f1', 'f2', 'f0', 'f3', 'f4', 'f5']);
    expect(b.pagination.has_more).toBe(false);
  });

  it('concise has no rationale; full adds rationale/suggestion/confidence/kind and summary', () => {
    const c = viewFindings(rv, pull, {}, BUDGET);
    expect(c.findings.every((f) => FindingConcise.safeParse(f).success && !('rationale' in f))).toBe(true);
    expect(c.summary).toBeUndefined();
    const f = viewFindings(rv, pull, { detail: 'full', limit: 1 }, BUDGET);
    expect(FindingFull.safeParse(f.findings[0]).success).toBe(true);
    expect(f.summary).toBe('ok');
  });

  it('state is derived from accepted_at / dismissed_at', () => {
    const v = viewFindings(
      review({ id: 'r', findings: [finding({ id: 'a', accepted_at: 'x' }), finding({ id: 'd', file: 'z.ts', dismissed_at: 'x' })] }),
      pull, {}, BUDGET,
    );
    expect(v.findings.map((f) => 'state' in f && f.state)).toEqual(['accepted', 'dismissed']);
  });

  it('outdated only when both shas are known and differ', () => {
    expect(viewFindings(review({ id: 'r', head_sha: 'old' }), pull, {}, BUDGET).outdated).toBe(true);
    expect(viewFindings(review({ id: 'r', head_sha: 'sha1' }), pull, {}, BUDGET).outdated).toBe(false);
    expect(viewFindings(review({ id: 'r', head_sha: null }), pull, {}, BUDGET).outdated).toBe(false);
    expect(viewFindings(review({ id: 'r', head_sha: 'old' }), { head_sha: null }, {}, BUDGET).outdated).toBe(false);
  });

  it('shape: pagination/truncation conform to their schemas; no findings → empty page', () => {
    const v = viewFindings(review({ id: 'r' }), pull, {}, BUDGET);
    expect(Pagination.safeParse(v.pagination).success).toBe(true);
    expect(Truncation.safeParse(v.truncation).success).toBe(true);
    expect(v.findings).toEqual([]);
    expect(renderFindingsText(v)).toContain('Findings 0-0 of 0');
  });

  describe('oversize / budget', () => {
    const huge = 'H'.repeat(50_000);
    const big = review({
      id: 'r',
      summary: huge,
      findings: [
        finding({ id: 'a', severity: 'CRITICAL', title: huge, rationale: huge, suggestion: huge }),
        finding({ id: 'b', file: 'b.ts' }),
        finding({ id: 'c', file: 'c.ts' }),
      ],
    });

    it('field caps apply and are reported', () => {
      const v = viewFindings(big, pull, { detail: 'full', limit: 1 }, BUDGET);
      const f = v.findings[0] as { title: string; rationale: string; suggestion: string };
      expect(f.title.length).toBeLessThanOrEqual(200);
      expect(f.rationale.length).toBeLessThanOrEqual(600);
      expect(f.suggestion.length).toBeLessThanOrEqual(600);
      expect(v.summary!.length).toBeLessThanOrEqual(1500);
      expect(v.truncation).toMatchObject({ truncated: true, reason: 'field_cap' });
    });

    it('a tiny budget still returns the first finding as a minimal projection and advances', () => {
      const v = viewFindings(big, pull, { detail: 'full' }, { concise: 500, full: 500 });
      expect(v.findings).toHaveLength(1);
      expect(FindingMinimal.safeParse(v.findings[0]).success).toBe(true);
      expect(v.truncation.truncated).toBe(true);
      expect(v.pagination.next_offset).toBe(1);
      expect(v.next).toContain('offset=1');
    });

    it('a paging loop over oversize items terminates and returns each id once', () => {
      const seen: string[] = [];
      let offset: number | null = 0;
      let pages = 0;
      while (offset !== null) {
        const v = viewFindings(big, pull, { detail: 'full', offset }, { concise: 500, full: 500 });
        seen.push(...v.findings.map((f) => f.id));
        offset = v.pagination.next_offset;
        if (++pages > 10) throw new Error('did not terminate');
      }
      expect(seen.sort()).toEqual(['a', 'b', 'c']);
    });

    it('every serialized response stays within budget (except a soft first item)', () => {
      const many = review({ id: 'r', findings: Array.from({ length: 100 }, (_, i) => finding({ id: `f${String(i).padStart(3, '0')}`, file: `f${i}.ts`, rationale: 'R'.repeat(600) })) });
      const v = viewFindings(many, pull, { detail: 'full', limit: 100 }, BUDGET);
      const size = JSON.stringify(v).length + renderFindingsText(v).length;
      expect(size).toBeLessThanOrEqual(BUDGET.full);
      expect(v.truncation.reason).toBe('budget');
      expect(v.pagination.has_more).toBe(true);
    });
  });

  it('text names the agent, run, outdated flag and continuation', () => {
    const v = viewFindings(review({ id: 'r', head_sha: 'old', findings }), pull, { limit: 2 }, BUDGET);
    const t = renderFindingsText(v);
    expect(t).toContain('Security');
    expect(t).toContain('run-of-r');
    expect(t).toContain('OUTDATED');
    expect(t).toContain('offset=2');
  });
});
