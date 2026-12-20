import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  MultiAgentRunRequest,
  MultiAgentRunStatus,
  MultiAgentRun,
  AgentColumnStatus,
  CostStatus,
} from '@devdigest/shared';

/**
 * AC-67: the two copies of the Zod contracts stay byte-identical, and the new
 * multi-agent shapes behave as the spec says (so the test asserts behaviour,
 * not only equality). `scripts/check-contracts.sh` stays the CI gate.
 */
const SERVER_SHARED = join(__dirname, '../src/vendor/shared');
const CLIENT_SHARED = join(__dirname, '../../client/src/vendor/shared');

function listFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...listFiles(full, rel));
    else out.push(rel);
  }
  return out;
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('multi-agent contracts', () => {
  it('AC-67 observability.ts is byte-identical in the server and client copies', () => {
    const server = readFileSync(join(SERVER_SHARED, 'contracts/observability.ts'));
    const client = readFileSync(join(CLIENT_SHARED, 'contracts/observability.ts'));
    // the two copies must match byte for byte
    expect(Buffer.compare(server, client)).toBe(0);
  });

  it('AC-67 both vendor/shared trees hold the same files with the same bytes', () => {
    const serverFiles = listFiles(SERVER_SHARED);
    const clientFiles = listFiles(CLIENT_SHARED);
    // no file exists in only one copy
    expect(clientFiles).toEqual(serverFiles);
    for (const rel of serverFiles) {
      const same = Buffer.compare(readFileSync(join(SERVER_SHARED, rel)), readFileSync(join(CLIENT_SHARED, rel))) === 0;
      // every shared file is identical in both copies
      expect({ file: rel, same }).toEqual({ file: rel, same: true });
    }
  });

  it('AC-67 MultiAgentRunRequest accepts 1 and 8 distinct uuids', () => {
    // the lower bound (1) is valid
    expect(MultiAgentRunRequest.safeParse({ agent_ids: [uuid(1)] }).success).toBe(true);
    // the upper bound (8) is valid
    expect(MultiAgentRunRequest.safeParse({ agent_ids: Array.from({ length: 8 }, (_, i) => uuid(i + 1)) }).success).toBe(true);
  });

  it('AC-67 MultiAgentRunRequest rejects 9 ids', () => {
    const nine = Array.from({ length: 9 }, (_, i) => uuid(i + 1));
    // more than 8 agents is refused
    expect(MultiAgentRunRequest.safeParse({ agent_ids: nine }).success).toBe(false);
  });

  it('AC-67 MultiAgentRunRequest rejects an empty list, duplicates and a non-uuid', () => {
    // an empty list is refused
    expect(MultiAgentRunRequest.safeParse({ agent_ids: [] }).success).toBe(false);
    // the same id twice is refused
    expect(MultiAgentRunRequest.safeParse({ agent_ids: [uuid(1), uuid(1)] }).success).toBe(false);
    // a value that is not a uuid is refused
    expect(MultiAgentRunRequest.safeParse({ agent_ids: ['not-a-uuid'] }).success).toBe(false);
  });

  it('AC-67 MultiAgentRunStatus accepts the four run words and rejects a bad status', () => {
    for (const s of ['running', 'done', 'partial', 'failed']) {
      // each documented multi-run status is valid
      expect(MultiAgentRunStatus.safeParse(s).success).toBe(true);
    }
    // 'queued' is a column status only, not a run status
    expect(MultiAgentRunStatus.safeParse('queued').success).toBe(false);
    // an arbitrary word is refused
    expect(MultiAgentRunStatus.safeParse('bogus').success).toBe(false);
  });

  it('AC-67 column and cost enums carry the spec values', () => {
    // a column can be queued, running, done, failed or cancelled
    expect(AgentColumnStatus.options).toEqual(['queued', 'running', 'done', 'failed', 'cancelled']);
    // cost knowledge is complete, partial or unknown
    expect(CostStatus.options).toEqual(['complete', 'partial', 'unknown']);
  });

  it('AC-67 MultiAgentRun keeps explicit nulls for unknown values and rejects a bad status', () => {
    const base = {
      id: 'm1',
      pr_id: 'p1',
      ran_at: '2026-12-18T10:00:00.000Z',
      status: 'running',
      completed_at: null,
      recovered_at: null,
      elapsed_ms: null,
      agent_count: 2,
      concurrency_limit: 4,
      global_concurrency_limit: 8,
      total_cost_usd: null,
      cost_status: 'unknown',
      cost_known_count: 0,
      columns: [],
      groups: [],
      ungrouped_finding_ids: [],
    };
    // a run with every unknown value as null is valid
    expect(MultiAgentRun.safeParse(base).success).toBe(true);
    // an omitted nullable field is not silently defaulted: it is refused
    const { total_cost_usd: _omit, ...withoutCost } = base;
    expect(MultiAgentRun.safeParse(withoutCost).success).toBe(false);
    // a status outside the enum is refused
    expect(MultiAgentRun.safeParse({ ...base, status: 'queued' }).success).toBe(false);
  });
});
