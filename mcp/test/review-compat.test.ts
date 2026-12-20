import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { StartReviewSchema } from '../src/api/schemas.js';
import { createHttpApi } from '../src/api/client.js';

/**
 * AC-110 / NFR-8: the MCP `startReview` contract stays compatible with the
 * `POST /pulls/:id/review { agentId }` response. The fixture is the single
 * source: the server it-test (review-compat.it.test.ts) asserts the REAL
 * `/review` body has this exact key set and value types; this test asserts the
 * MCP side still parses it. Drift on either side fails one of the two tests.
 */
const fixtureText = readFileSync(new URL('./fixtures/review-start.json', import.meta.url), 'utf8');
const fixture: unknown = JSON.parse(fixtureText);

function fakeFetch(body: unknown) {
  const calls: { url: string; method: string; body: string | null }[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, calls };
}

describe('MCP startReview compatibility with POST /pulls/:id/review', () => {
  it('AC-110 NFR-8 the shared fixture parses with StartReviewSchema and has exactly one run with the three keys', () => {
    const parsed = StartReviewSchema.safeParse(fixture);
    // the recorded /review body must satisfy the MCP schema
    expect(parsed.success).toBe(true);
    // the fixture documents exactly one run with the key set {run_id, agent_id, agent_name}
    const runs = (fixture as { runs: Record<string, unknown>[] }).runs;
    expect(runs).toHaveLength(1);
    expect(Object.keys(runs[0]!).sort()).toEqual(['agent_id', 'agent_name', 'run_id']);
    // the body has no keys other than `runs`
    expect(Object.keys(fixture as object)).toEqual(['runs']);
  });

  it('AC-110 NFR-8 ApiClient.startReview posts {agentId} and returns the parsed fixture body', async () => {
    const { fn, calls } = fakeFetch(fixture);
    const api = createHttpApi({ baseUrl: 'http://127.0.0.1:3001', requestTimeoutMs: 15_000, fetch: fn });
    const res = await api.startReview('pr-1', '3b241101-e2bb-4255-8caf-4136c566a962');
    // the MCP call keeps its request shape: POST /pulls/:id/review with only {agentId}
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe('http://127.0.0.1:3001/pulls/pr-1/review');
    expect(JSON.parse(calls[0]!.body!)).toEqual({ agentId: '3b241101-e2bb-4255-8caf-4136c566a962' });
    // the response body comes back unchanged
    expect(res).toEqual(fixture);
  });

  it('AC-110 NFR-8 a body without agent_name is rejected by the schema', () => {
    const copy = JSON.parse(fixtureText) as { runs: Record<string, unknown>[] };
    delete copy.runs[0]!['agent_name'];
    // dropping a required key must make the contract fail (guards against a silent schema loosening)
    expect(StartReviewSchema.safeParse(copy).success).toBe(false);
  });
});
