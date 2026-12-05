import { describe, expect, it } from 'vitest';
import { ToolError } from '../src/core/errors.js';
import { resolveAgent, resolvePull, resolveRepo, resolveRepoRef } from '../src/core/resolvers.js';
import { agent, FakeApi, pull, repo } from './support/fake-api.js';

const rejects = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ToolError);
    return e as ToolError;
  }
  throw new Error('expected rejection');
};

describe('resolveRepoRef (repo XOR repo_id)', () => {
  const api = () => new FakeApi({ repos: [repo('uuid-1', 'Acme/Payments-API')] });
  it('resolves by owner/name', async () => {
    expect((await resolveRepoRef(api(), { repo: 'acme/payments-api' })).id).toBe('uuid-1');
  });
  it('resolves by DevDigest repo_id', async () => {
    expect((await resolveRepoRef(api(), { repo_id: 'uuid-1' })).full_name).toBe('Acme/Payments-API');
  });
  it('blank counts as not set (form clients)', async () => {
    expect((await resolveRepoRef(api(), { repo: '', repo_id: 'uuid-1' })).id).toBe('uuid-1');
    expect((await resolveRepoRef(api(), { repo: 'acme/payments-api', repo_id: '  ' })).id).toBe('uuid-1');
  });
  it('both given → invalid_argument; neither → invalid_argument', async () => {
    expect((await rejects(resolveRepoRef(api(), { repo: 'a/b', repo_id: 'uuid-1' }))).code).toBe('invalid_argument');
    expect((await rejects(resolveRepoRef(api(), {}))).code).toBe('invalid_argument');
    expect((await rejects(resolveRepoRef(api(), { repo: ' ' }))).code).toBe('invalid_argument');
  });
  it('unknown repo_id → repo_not_found listing known repos with ids', async () => {
    const e = await rejects(resolveRepoRef(api(), { repo_id: 'nope' }));
    expect(e.code).toBe('repo_not_found');
    expect(e.next).toContain('Acme/Payments-API (uuid-1)');
  });
  it('an id passed as `repo` is rejected with a pointer to repo_id', async () => {
    const e = await rejects(resolveRepoRef(api(), { repo: 'b0a9db14-ee8b-42ff-ba62-40afefc47fdf' }));
    expect(e.code).toBe('invalid_argument');
    expect(e.next).toContain('repo_id');
  });
});

describe('resolveRepo', () => {
  const api = new FakeApi({ repos: [repo('r1', 'Acme/Payments-API')] });
  it('matches case-insensitively', async () => {
    expect((await resolveRepo(api, 'acme/payments-api')).id).toBe('r1');
  });
  it('rejects a malformed value without calling the API', async () => {
    const e = await rejects(resolveRepo(new FakeApi(), 'payments-api'));
    expect(e.code).toBe('invalid_argument');
  });
  it('repo_not_found lists known repos', async () => {
    const e = await rejects(resolveRepo(api, 'x/y'));
    expect(e.code).toBe('repo_not_found');
    expect(e.next).toContain('Acme/Payments-API');
  });
});

describe('resolvePull', () => {
  const api = new FakeApi({ pulls: { r1: [pull('p1', 482), pull('p2', 7)] } });
  it('finds by number', async () => {
    expect((await resolvePull(api, repo('r1', 'a/b'), 482)).id).toBe('p1');
  });
  it('pr_not_found lists known numbers', async () => {
    const e = await rejects(resolvePull(api, repo('r1', 'a/b'), 9));
    expect(e.code).toBe('pr_not_found');
    expect(e.next).toContain('#482');
  });
});

describe('resolveAgent', () => {
  const api = new FakeApi({
    agents: [
      agent({ id: 'a1', name: 'Security' }),
      agent({ id: 'a2', name: 'Perf' }),
      agent({ id: 'a3', name: 'perf' }),
      agent({ id: 'Security', name: 'Odd' }), // an id equal to another agent's name
    ],
  });
  it('exact id wins over a name match', async () => {
    expect((await resolveAgent(api, 'Security')).id).toBe('Security');
    expect((await resolveAgent(api, 'a1')).name).toBe('Security');
  });
  it('unique case-insensitive name resolves', async () => {
    const one = new FakeApi({ agents: [agent({ id: 'a1', name: 'Security' })] });
    expect((await resolveAgent(one, 'security')).id).toBe('a1');
  });
  it('several name matches → agent_ambiguous with ids, never auto-picked', async () => {
    const e = await rejects(resolveAgent(api, 'PERF'));
    expect(e.code).toBe('agent_ambiguous');
    expect(e.next).toContain('a2');
    expect(e.next).toContain('a3');
  });
  it('none → agent_not_found pointing at list_agents', async () => {
    const e = await rejects(resolveAgent(api, 'ghost'));
    expect(e.code).toBe('agent_not_found');
    expect(e.next).toContain('list_agents');
  });
});
