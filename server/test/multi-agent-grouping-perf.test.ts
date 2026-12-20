import { describe, it, expect } from 'vitest';
import type { FindingRecord } from '@devdigest/shared';
import { groupFindings } from '../src/modules/multi-agent/domain/grouping.js';

/** NFR-2: grouping 400 findings stays under 50 ms (median). Opt-in: `PERF=1`. */
const perf = process.env.PERF === '1' ? describe : describe.skip;

const finding = (id: string, file: string, line: number, title: string): FindingRecord => ({
  id,
  severity: 'WARNING',
  category: 'bug',
  title,
  file,
  start_line: line,
  end_line: line + 5,
  rationale: 'r',
  suggestion: null,
  confidence: 0.9,
  kind: 'finding',
  review_id: `rv-${id}`,
  accepted_at: null,
  dismissed_at: null,
});

perf('NFR-2 grouping performance', () => {
  it('groups 400 findings with a median under 50 ms', () => {
    const runs = [0, 1, 2, 3].map((r) => ({
      run_id: `r${r}`,
      agent_id: `ag${r}`,
      agent_name: `Agent ${r}`,
      status: 'done' as const,
      findings: Array.from({ length: 100 }, (_, i) =>
        finding(`f${r}-${i}`, `src/file${i % 10}.ts`, (i % 20) * 3 + 1, `issue ${i % 7} handler ${r} token${i}`),
      ),
    }));
    const times: number[] = [];
    for (let i = 0; i < 11; i++) {
      const t0 = performance.now();
      groupFindings({ runs });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[5]!).toBeLessThan(50);
  });
});
