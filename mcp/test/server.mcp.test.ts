import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createServer, INSTRUCTIONS, TOOLS } from '../src/server.js';
import type { Run } from '../src/api/types.js';
import { fakeClock, seededApi } from './support/ctx.js';
import { review, type FakeApi } from './support/fake-api.js';

async function connect(api: FakeApi, env: NodeJS.ProcessEnv = {}) {
  const server = createServer({ api, config: loadConfig(env), clock: fakeClock() });
  const client = new Client({ name: 't', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const run = (over: Partial<Run>): Run => ({ run_id: 'run1', agent_id: 'a1', agent_name: 'Security', status: 'done', error: null, duration_ms: 1, cost_usd: 0, ran_at: '2026-01-01T00:00:00.000Z', ...over });

/** The first listRuns after startReview finds the run finished. */
function finishOnPoll(api: FakeApi, status: 'done' | 'failed', withReview: boolean) {
  api.onCall = (method) => {
    if (method !== 'listRuns') return;
    const r = (api.data.runs['p1'] ?? []).find((x) => x.status === 'running');
    if (r) api.finishRun('p1', r.run_id, { status, ...(status === 'failed' ? { error: 'boom' } : {}), ...(withReview ? { review: review({ id: 'rv', run_id: r.run_id, agent_id: r.agent_id }) } : {}) });
  };
}

describe('MCP server (in-memory client)', () => {
  it('exposes exactly 5 tools with flat schemas and the agreed annotations', async () => {
    const client = await connect(seededApi());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['get_blast_radius', 'get_conventions', 'get_findings', 'list_agents', 'run_agent_on_pr'].sort(),
    );
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      for (const [k, v] of Object.entries(t.inputSchema.properties ?? {})) {
        const p = v as { type?: string };
        expect(['string', 'integer', 'number', 'boolean'], `${t.name}.${k}`).toContain(p.type);
      }
      expect(t.outputSchema?.type).toBe('object');
      expect(t.description!.length).toBeLessThan(300);
    }
    // repo XOR repo_id: both advertised as optional strings with a hint, in every repo tool
    for (const t of tools.filter((x) => x.name !== 'list_agents')) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      expect(props.repo?.description, t.name).toContain('repo_id');
      expect(props.repo_id?.description, t.name).toContain('/repos/');
      expect(t.inputSchema.required ?? [], t.name).not.toContain('repo');
    }
    const a = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    const pick = (n: string) => {
      const x = a[n]!;
      return [x.readOnlyHint, x.destructiveHint, x.idempotentHint, x.openWorldHint];
    };
    expect(pick('list_agents')).toEqual([true, false, true, false]);
    expect(pick('get_conventions')).toEqual([true, false, true, false]);
    expect(pick('get_findings')).toEqual([false, false, true, true]);
    expect(pick('run_agent_on_pr')).toEqual([false, false, false, true]);
    expect(pick('get_blast_radius')).toEqual([true, false, true, false]);
    expect(TOOLS).toHaveLength(5);
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    expect(INSTRUCTIONS.split('\n').length).toBeLessThanOrEqual(3);
  });

  it('list_agents / blast pr_not_found / not-found error: structuredContent passes client-side outputSchema validation', async () => {
    const client = await connect(seededApi());
    const agents = await client.callTool({ name: 'list_agents', arguments: {} });
    expect(agents.isError).toBeFalsy();
    expect((agents.structuredContent as any).total).toBe(2);
    const blast = await client.callTool({ name: 'get_blast_radius', arguments: { repo: 'acme/payments-api', pr: 482 } });
    expect(blast.isError).toBe(true); // PR not synced locally → actionable pr_not_found, validated against outputSchema
    expect((blast.structuredContent as any).error.code).toBe('pr_not_found');
    const nf = await client.callTool({ name: 'get_findings', arguments: { repo: 'nope/nope', pr: 1 } });
    expect(nf.isError).toBe(true);
    expect((nf.structuredContent as any).error.code).toBe('repo_not_found');
  });

  it('get_findings: done, still_running, failed, cancelled all validate; never starts or cancels', async () => {
    const api = seededApi();
    api.data.reviews['p1'] = [review({ id: 'rv1', run_id: 'run1', agent_id: 'a1' })];
    api.data.runs['p1'] = [
      run({}),
      run({ run_id: 'runF', status: 'failed', error: 'boom' }),
      run({ run_id: 'runC', status: 'cancelled' }),
      run({ run_id: 'runR', status: 'running' }),
    ];
    const client = await connect(api);
    const get = (extra: Record<string, unknown>) =>
      client.callTool({ name: 'get_findings', arguments: { repo: 'acme/payments-api', pr: 482, ...extra } });
    const statuses = [
      [{}, 'done', false],
      [{ run_id: 'run1' }, 'done', false],
      [{ run_id: 'runR' }, 'still_running', false],
      [{ run_id: 'runF' }, 'failed', false],
      [{ run_id: 'runC' }, 'cancelled', false],
    ] as const;
    for (const [args, status, isErr] of statuses) {
      const r = await get(args);
      expect((r.structuredContent as any).status, JSON.stringify(args)).toBe(status);
      expect(Boolean(r.isError)).toBe(isErr);
    }
    const bad = await get({ run_id: 'ghost' });
    expect(bad.isError).toBe(true);
    expect((bad.structuredContent as any).error.code).toBe('run_not_found');
    const names = api.calls.map((c) => c.method);
    expect(names).not.toContain('startReview');
    expect(names).not.toContain('cancelRun');
  });

  it('run_agent_on_pr: done (created) and still_running validate end-to-end', async () => {
    const api = seededApi();
    finishOnPoll(api, 'done', true);
    const client = await connect(api);
    const r = await client.callTool({ name: 'run_agent_on_pr', arguments: { repo: 'acme/payments-api', pr: 482, agent: 'a1' } });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as any).status).toBe('done');
    expect((r.structuredContent as any).origin).toBe('created');
    expect(api.calls.filter((c) => c.method === 'startReview')).toHaveLength(1);

    const api2 = seededApi(); // run never finishes → deadline → still_running
    const slow = await connect(api2);
    const s = await slow.callTool({ name: 'run_agent_on_pr', arguments: { repo: 'acme/payments-api', pr: 482, agent: 'a2', max_wait_seconds: 10 } });
    expect(s.isError).toBeFalsy();
    expect((s.structuredContent as any).status).toBe('still_running');
    expect(api2.calls.filter((c) => c.method === 'cancelRun')).toHaveLength(0);
  });

  it('run_agent_on_pr failed run is an error result that still validates', async () => {
    const api = seededApi();
    finishOnPoll(api, 'failed', false);
    const client = await connect(api);
    const r = await client.callTool({ name: 'run_agent_on_pr', arguments: { repo: 'acme/payments-api', pr: 482, agent: 'a1' } });
    expect(r.isError).toBe(true);
    expect((r.structuredContent as any).status).toBe('failed');
  });

  it('two parallel run_agent_on_pr calls through the server share ONE LaunchGuard: one startReview', async () => {
    const api = seededApi();
    finishOnPoll(api, 'done', true);
    const client = await connect(api);
    const args = { repo: 'acme/payments-api', pr: 482, agent: 'a1' };
    const [x, y] = await Promise.all([
      client.callTool({ name: 'run_agent_on_pr', arguments: args }),
      client.callTool({ name: 'run_agent_on_pr', arguments: args }),
    ]);
    expect(api.calls.filter((c) => c.method === 'startReview')).toHaveLength(1);
    expect([(x.structuredContent as any).origin, (y.structuredContent as any).origin].sort()).toEqual(['created', 'joined']);
  });

  it('default wait stays below the 60 s default client timeout', () => {
    expect(loadConfig({}).wait.defaultSeconds).toBeLessThan(60);
  });
});
