import type { AgentColumnStatus, CostStatus } from '@devdigest/shared';

/** NOT_IMPLEMENTED (T10/T11). */
export function finalStatus(_statuses: string[]): 'done' | 'partial' | 'failed' {
  throw new Error('NOT_IMPLEMENTED');
}

export function costSummary(_runs: { status: string | null; cost_usd: number | null }[]): {
  total_cost_usd: number | null;
  cost_status: CostStatus;
  cost_known_count: number;
} {
  throw new Error('NOT_IMPLEMENTED');
}

export function columnStatus(_stored: string | null, _startedAt: string | null): AgentColumnStatus {
  throw new Error('NOT_IMPLEMENTED');
}

export function elapsedMs(
  _ranAt: Date,
  _completedAt: Date | null,
  _recoveredAt: Date | null,
): number | null {
  throw new Error('NOT_IMPLEMENTED');
}

export function requestHash(_prId: string, _agentIds: string[]): string {
  throw new Error('NOT_IMPLEMENTED');
}

export function isValidIdempotencyKey(_k: string): boolean {
  throw new Error('NOT_IMPLEMENTED');
}
