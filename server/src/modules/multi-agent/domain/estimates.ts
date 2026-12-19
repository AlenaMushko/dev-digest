import type { AgentRunEstimate } from '@devdigest/shared';

function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Summarise comparable run history. Duration and cost have separate sample
 * sizes (a run may know one but not the other); an empty sample is `null`,
 * never 0 (AC-23).
 */
export function summarizeHistory(
  rows: { duration_ms: number | null; cost_usd: number | null }[],
): Omit<AgentRunEstimate, 'agent_id' | 'provider' | 'model'> {
  const durations = rows.map((r) => r.duration_ms).filter((v): v is number => v != null);
  const costs = rows.map((r) => r.cost_usd).filter((v): v is number => v != null);
  return {
    duration_sample_size: durations.length,
    avg_duration_ms: mean(durations),
    cost_sample_size: costs.length,
    avg_cost_usd: mean(costs),
  };
}
