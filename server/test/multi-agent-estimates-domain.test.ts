import { describe, it, expect } from 'vitest';
import { summarizeHistory } from '../src/modules/multi-agent/domain/estimates.js';
import { ESTIMATE_WINDOW } from '../src/modules/multi-agent/constants.js';

describe('summarizeHistory', () => {
  it('AC-22 the estimate window is the last 10 runs', () => {
    expect(ESTIMATE_WINDOW).toBe(10);
  });

  it('AC-22 averages only non-null values, with separate sample sizes', () => {
    const out = summarizeHistory([
      { duration_ms: 1000, cost_usd: 0.1 },
      { duration_ms: 3000, cost_usd: null },
      { duration_ms: null, cost_usd: 0.3 },
    ]);
    expect(out).toEqual({
      duration_sample_size: 2,
      avg_duration_ms: 2000,
      cost_sample_size: 2,
      avg_cost_usd: expect.closeTo(0.2, 10),
    });
  });

  it('AC-23 an empty sample gives null, never 0', () => {
    expect(summarizeHistory([])).toEqual({
      duration_sample_size: 0,
      avg_duration_ms: null,
      cost_sample_size: 0,
      avg_cost_usd: null,
    });
    // a metric nobody knows stays null while the other is known
    expect(summarizeHistory([{ duration_ms: 500, cost_usd: null }])).toMatchObject({
      avg_duration_ms: 500,
      cost_sample_size: 0,
      avg_cost_usd: null,
    });
  });
});
