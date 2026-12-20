import { describe, it, expect } from 'vitest';
import {
  columnStatus,
  costSummary,
  elapsedMs,
  finalStatus,
  isValidIdempotencyKey,
  requestHash,
} from '../src/modules/multi-agent/domain/lifecycle.js';

describe('lifecycle domain edges', () => {
  it('AC-126 an empty run list is failed, never done', () => {
    expect(finalStatus([])).toBe('failed');
  });

  it('AC-86 a run set without any run reports unknown cost', () => {
    expect(costSummary([])).toEqual({ total_cost_usd: null, cost_status: 'unknown', cost_known_count: 0 });
  });

  it('AC-128 a failed run with a known cost still counts toward the total', () => {
    expect(costSummary([{ status: 'failed', cost_usd: 0.02 }, { status: 'done', cost_usd: 0.03 }])).toMatchObject({
      cost_status: 'complete',
      cost_known_count: 2,
    });
  });

  it('AC-120 a run with no stored status is still queued', () => {
    expect(columnStatus(null, null)).toBe('queued');
  });

  it('AC-129 a clock step backwards never gives a negative elapsed time', () => {
    expect(elapsedMs(new Date('2026-12-18T10:00:05Z'), new Date('2026-12-18T10:00:00Z'), null)).toBe(0);
  });

  it('AC-71 the hash does not depend on how ids are joined (ids with a comma-like split stay distinct)', () => {
    expect(requestHash('p', ['ab', 'c'])).not.toBe(requestHash('p', ['a', 'bc']));
  });

  it('AC-72 a newline is not a valid key character', () => {
    expect(isValidIdempotencyKey('abc\n')).toBe(false);
  });
});
