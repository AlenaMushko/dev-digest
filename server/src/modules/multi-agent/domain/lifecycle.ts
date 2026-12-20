import { createHash } from 'node:crypto';
import type { AgentColumnStatus, CostStatus } from '@devdigest/shared';

const TERMINAL = new Set(['done', 'failed', 'cancelled']);

/** AC-126: all done → done; some done and some not → partial; none done → failed. */
export function finalStatus(statuses: string[]): 'done' | 'partial' | 'failed' {
  const done = statuses.filter((s) => s === 'done').length;
  if (done === 0) return 'failed';
  return done === statuses.length ? 'done' : 'partial';
}

/**
 * AC-86 / AC-128: the cost of a run is only what is known. `complete` needs
 * every run terminal with a cost; no known cost at all is `unknown`.
 */
export function costSummary(runs: { status: string | null; cost_usd: number | null }[]): {
  total_cost_usd: number | null;
  cost_status: CostStatus;
  cost_known_count: number;
} {
  const known = runs.filter((r) => r.cost_usd != null);
  if (known.length === 0) return { total_cost_usd: null, cost_status: 'unknown', cost_known_count: 0 };
  const total = known.reduce((sum, r) => sum + r.cost_usd!, 0);
  const complete = runs.every((r) => r.status != null && TERMINAL.has(r.status) && r.cost_usd != null);
  return { total_cost_usd: total, cost_status: complete ? 'complete' : 'partial', cost_known_count: known.length };
}

/** AC-120: a stored `running` run is `queued` until it got its `started_at`. */
export function columnStatus(stored: string | null, startedAt: string | null): AgentColumnStatus {
  if (stored === 'done' || stored === 'failed' || stored === 'cancelled') return stored;
  if (stored === 'running' && startedAt != null) return 'running';
  return 'queued';
}

/** AC-129: completed − ran, null while running and after a recovery (no real end time). */
export function elapsedMs(ranAt: Date, completedAt: Date | null, recoveredAt: Date | null): number | null {
  if (completedAt == null || recoveredAt != null) return null;
  return Math.max(0, completedAt.getTime() - ranAt.getTime());
}

/** Stable fingerprint of a launch request: the PR and the agent ids in order. */
export function requestHash(prId: string, agentIds: string[]): string {
  return createHash('sha256').update(`${prId}\n${agentIds.join(',')}`).digest('hex');
}

/** AC-72: 1–128 characters of `[A-Za-z0-9_-]`. */
export function isValidIdempotencyKey(k: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(k);
}
