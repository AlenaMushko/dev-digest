import type { AgentRunEstimate } from '@devdigest/shared';

/** Summarise comparable run history. NOT_IMPLEMENTED (T12). */
export function summarizeHistory(
  _rows: { duration_ms: number | null; cost_usd: number | null }[],
): Omit<AgentRunEstimate, 'agent_id' | 'provider' | 'model'> {
  throw new Error('NOT_IMPLEMENTED');
}
