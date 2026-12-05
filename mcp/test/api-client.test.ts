import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createHttpApi, parseRetryAfter } from '../src/api/client.js';
import { ApiAbortedError, ApiContractError, ApiHttpError, ApiUnreachableError } from '../src/api/errors.js';

interface Seen { url: string; method: string; headers: Headers; body: string | null }

function fakeFetch(respond: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const seen: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : null,
    };
    calls.push(seen);
    if (init?.signal?.aborted) throw init.signal.reason;
    return respond(seen);
  }) as typeof fetch;
  return { fn, calls };
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const make = (f: typeof fetch) => createHttpApi({ baseUrl: 'http://127.0.0.1:3001', requestTimeoutMs: 15_000, fetch: f });

describe('http api: exact paths, methods, bodies', () => {
  it('uses the verified endpoints', async () => {
    const { fn, calls } = fakeFetch((s) => {
      if (s.url.endsWith('/review')) return json({ runs: [{ run_id: 'r1', agent_id: 'a1', agent_name: 'Sec' }] });
      if (s.url.endsWith('/cancel')) return json({ ok: true });
      if (s.url.endsWith('/conventions')) return json({ scan: null, candidates: [] });
      return json([]);
    });
    const api = make(fn);
    await api.listAgents();
    await api.listRepos();
    await api.listPulls('repo 1');
    await api.listRuns('p1');
    await api.activeRuns('p1');
    expect(await api.startReview('p1', 'a1')).toEqual({ runs: [{ run_id: 'r1', agent_id: 'a1', agent_name: 'Sec' }] });
    await api.cancelRun('r1');
    await api.listReviews('p1');
    expect(await api.listConventions('repo1')).toEqual({ scan: null, candidates: [] });

    expect(calls.map((c) => `${c.method} ${c.url.replace('http://127.0.0.1:3001', '')}`)).toEqual([
      'GET /agents',
      'GET /repos',
      'GET /repos/repo%201/pulls',
      'GET /pulls/p1/runs',
      'GET /pulls/p1/runs/active',
      'POST /pulls/p1/review',
      'POST /runs/r1/cancel',
      'GET /pulls/p1/reviews',
      'GET /repos/repo1/conventions',
    ]);
    const start = calls[5]!;
    expect(JSON.parse(start.body!)).toEqual({ agentId: 'a1' });
    expect(start.headers.get('content-type')).toBe('application/json');
    // cancel has no body → no content-type (Fastify rejects an empty JSON body)
    expect(calls[6]!.body).toBeNull();
    expect(calls[6]!.headers.has('content-type')).toBe(false);
  });

  it('never sends Origin, and Node fetch really sends none over the wire', async () => {
    const { fn, calls } = fakeFetch(() => json([]));
    await make(fn).listAgents();
    expect(calls[0]!.headers.has('origin')).toBe(false);

    let seenOrigin: string | undefined | null = null;
    const srv = http.createServer((req, res) => {
      seenOrigin = req.headers.origin;
      res.setHeader('content-type', 'application/json');
      res.end('[]');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const api = createHttpApi({ baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, requestTimeoutMs: 5000 });
      expect(await api.listAgents()).toEqual([]);
      expect(seenOrigin).toBeUndefined();
    } finally {
      srv.close();
    }
  });
});

describe('http api: runtime validation', () => {
  it('strips unknown fields and keeps the ones we use', async () => {
    const { fn } = fakeFetch(() => json([{ id: 'a', name: 'n', enabled: true, system_prompt: 'SECRET PROMPT', extra: 1 }]));
    const [agent] = await make(fn).listAgents();
    expect(agent).toEqual({ id: 'a', name: 'n', enabled: true });
  });

  it('maps a malformed body to ApiContractError', async () => {
    const { fn } = fakeFetch(() => json([{ id: 'a' }]));
    await expect(make(fn).listAgents()).rejects.toBeInstanceOf(ApiContractError);
    const { fn: html } = fakeFetch(() => new Response('<html>', { status: 200 }));
    await expect(make(html).listRepos()).rejects.toThrow(/not JSON/);
  });
});

describe('http api: error mapping', () => {
  it('maps the API error envelope to ApiHttpError', async () => {
    const { fn } = fakeFetch(() => json({ error: { code: 'not_found', message: 'Pull request not found' } }, 404));
    const err = await make(fn).listRuns('x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiHttpError);
    expect(err).toMatchObject({ status: 404, code: 'not_found', message: 'Pull request not found', retryAfterMs: null });
  });

  it('keeps status-only info for non-JSON error bodies (5xx)', async () => {
    const { fn } = fakeFetch(() => new Response('boom', { status: 502 }));
    const err = await make(fn).startReview('p', 'a').catch((e) => e);
    expect(err).toMatchObject({ status: 502, code: null, message: 'HTTP 502' });
  });

  it('exposes Retry-After on 429', async () => {
    const { fn } = fakeFetch(() => json({ error: { code: 'rate_limited', message: 'slow down' } }, 429, { 'retry-after': '7' }));
    const err = await make(fn).startReview('p', 'a').catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfterMs: 7000 });
  });

  it('parseRetryAfter handles seconds, dates and junk', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter('Wed, 01 Jan 2031 00:00:10 GMT', Date.parse('Wed, 01 Jan 2031 00:00:00 GMT'))).toBe(10_000);
    expect(parseRetryAfter('soon')).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });

  it('maps connection failures to ApiUnreachableError (not timed out)', async () => {
    const { fn } = fakeFetch(() => { throw new TypeError('fetch failed'); });
    const err = await make(fn).listAgents().catch((e) => e);
    expect(err).toBeInstanceOf(ApiUnreachableError);
    expect(err.timedOut).toBe(false);
  });

  it('times out as ApiUnreachableError{timedOut} and honours a tighter per-call timeout', async () => {
    const hang = (async (_u: string | URL, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason)))) as typeof fetch;
    const t0 = Date.now();
    const err = await make(hang).listRuns('p', { timeoutMs: 40 }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiUnreachableError);
    expect(err.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('a caller abort is ApiAbortedError, not "unreachable"', async () => {
    const hang = (async (_u: string | URL, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason)))) as typeof fetch;
    const ac = new AbortController();
    const p = make(hang).activeRuns('p', { signal: ac.signal }).catch((e) => e);
    ac.abort('esc');
    expect(await p).toBeInstanceOf(ApiAbortedError);
  });

  it('does not retry on its own (one request per call, also for 429/5xx)', async () => {
    const { fn, calls } = fakeFetch(() => json({ error: { code: 'x', message: 'y' } }, 503));
    await make(fn).startReview('p', 'a').catch(() => undefined);
    expect(calls).toHaveLength(1);
  });
});

describe('http api: blast radius', () => {
  const body = {
    changed_symbols: [],
    downstream: [],
    summary: 's',
    head_sha: null,
    index_sha: null,
    indexed_at: null,
    degraded: true,
    reason: 'no_data',
    stats: { symbols: 0, callers: 0, endpoints: 0, crons: 0 },
    truncated: false,
  };

  it('GET /repos/:id/pulls/:number/blast-radius, no Origin, no body; never the PR list', async () => {
    const { fn, calls } = fakeFetch(() => json(body));
    expect((await make(fn).getBlastRadius('repo 1', 482)).reason).toBe('no_data');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'http://127.0.0.1:3001/repos/repo%201/pulls/482/blast-radius', body: null });
    expect(calls[0]!.headers.has('origin')).toBe(false);
  });

  it('a body that breaks the contract is api_contract_mismatch; a 404 stays an ApiHttpError', async () => {
    const bad = fakeFetch(() => json({ ...body, stats: undefined }));
    await expect(make(bad.fn).getBlastRadius('r', 1)).rejects.toBeInstanceOf(ApiContractError);
    const nf = fakeFetch(() => json({ error: { code: 'not_found', message: 'PR not found' } }, 404));
    await expect(make(nf.fn).getBlastRadius('r', 1)).rejects.toMatchObject({ status: 404 });
  });
});

