import { describe, it, expect } from 'vitest';
import { ProjectContextService } from '../src/modules/project-context/service.js';
import type {
  DocReadResult,
  DocumentSource,
  ProjectContextRepository,
} from '../src/modules/project-context/ports.js';

const WS = 'ws1';
const REPO = 'repo1';
const ROOT = '/clone';

function build(opts: { reads?: Record<string, DocReadResult>; discovered?: { path: string; size: number }[] | null; onRead?: (rel: string) => void } = {}) {
  const writes: string[][] = [];
  const repo: ProjectContextRepository = {
    findRepo: async (ws, id) => (ws === WS && id === REPO ? { id, clonePath: ROOT } : null),
    findAgent: async (ws, id) => (ws === WS && id === 'a1' ? { id } : null),
    findSkill: async (ws, id) => (ws === WS && (id === 's1' || id === 's2') ? { id, name: id === 's1' ? 'Alpha' : 'Beta' } : null),
    agentDocs: async () => [
      { path: 'b.md', order: 1 },
      { path: 'a.md', order: 0 },
    ],
    promptSkillsOf: async () => [
      { skillId: 's1', name: 'Alpha' },
      { skillId: 's2', name: 'Beta' },
    ],
    skillDocs: async () => [
      { skillId: 's1', path: 'a.md', order: 0 }, // duplicate of an agent doc
      { skillId: 's1', path: 'c.md', order: 1 },
      { skillId: 's2', path: 'c.md', order: 0 }, // duplicate of s1
      { skillId: 's2', path: 'd.md', order: 1 },
    ],
    replaceAgentDocs: async (_w, _a, _r, paths) => (writes.push(paths), true),
    replaceSkillDocs: async (_w, _a, _r, paths) => (writes.push(paths), true),
    usage: async () => ({ agents: 1, skills: 2 }),
  };
  const docs: DocumentSource = {
    discover: async () =>
      opts.discovered === undefined
        ? ['a.md', 'b.md', 'c.md', 'd.md'].map((path) => ({ path, size: 10 }))
        : opts.discovered,
    readText: async (_root, rel) => (opts.onRead?.(rel), opts.reads?.[rel] ?? { ok: true, text: `text of ${rel}` }),
  };
  const service = new ProjectContextService({ repo, docs, tokens: { count: (t) => t.length } });
  return { service, writes };
}

describe('ProjectContextService', () => {
  it('AC-25 EC-23 a run reads each effective document exactly once', async () => {
    const read: string[] = [];
    const { service } = build({ onRead: (rel) => read.push(rel) });
    await service.resolveForRun({ workspaceId: WS, agentId: 'a1', repo: { id: REPO, clonePath: ROOT } });
    expect([...read].sort()).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
  });

  it('AC-16 AC-24 tab and run use the same ordered effective set', async () => {
    const { service } = build({ reads: { 'd.md': { ok: false, reason: 'not_found' } } });
    const tab = await service.getAgentContext(WS, 'a1', REPO);
    const run = await service.resolveForRun({ workspaceId: WS, agentId: 'a1', repo: { id: REPO, clonePath: ROOT } });
    expect(tab.items.map((i) => i.path)).toEqual(['a.md', 'b.md', 'c.md', 'd.md']);
    expect(run.snapshot.documents.map((d) => d.path)).toEqual(tab.items.map((i) => i.path));
    expect(tab.items.map((i) => i.origin)).toEqual(['agent', 'agent', 'Alpha', 'Beta']);
    expect(run.docs.map((d) => d.path)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(run.snapshot.total_tokens).toBe(tab.total_tokens);
  });

  it('AC-42 a foreign agent, skill or repo is a 404 and writes nothing', async () => {
    const { service, writes } = build();
    await expect(service.getAgentContext('other', 'a1', REPO)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setAgentContext(WS, 'a1', { repo_id: 'nope', paths: ['a.md'] })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setSkillContext(WS, 'zzz', { repo_id: REPO, paths: ['a.md'] })).rejects.toMatchObject({ statusCode: 404 });
    expect(writes).toEqual([]);
  });

  it('AC-42 resolveForRun with a foreign agent or repo is a 404 and reads nothing', async () => {
    const { service } = build();
    const reads: string[] = [];
    const spy = (service as unknown as { deps: { docs: { readText: (...a: unknown[]) => unknown } } }).deps.docs;
    const orig = spy.readText;
    spy.readText = (...a) => (reads.push(String(a[1])), orig(...a));
    await expect(
      service.resolveForRun({ workspaceId: 'other', agentId: 'a1', repo: { id: REPO, clonePath: ROOT } }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      service.resolveForRun({ workspaceId: WS, agentId: 'nope', repo: { id: REPO, clonePath: ROOT } }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      service.resolveForRun({ workspaceId: WS, agentId: 'a1', repo: { id: 'nope', clonePath: ROOT } }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(reads).toEqual([]);
  });

  it('AC-41 usage rejects a bad path with 400 before touching the repo', async () => {
    const { service } = build();
    await expect(service.usage(WS, 'unknown-repo', '../x.md')).rejects.toMatchObject({ statusCode: 400, code: 'invalid_context_path' });
    await expect(service.usage(WS, 'unknown-repo', 'a.md')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('AC-41 PUT with an undiscovered path persists nothing; dedupes valid ones', async () => {
    const { service, writes } = build({ discovered: [{ path: 'a.md', size: 5 }, { path: 'big.md', size: 70000 }] });
    await expect(service.setSkillContext(WS, 's1', { repo_id: REPO, paths: ['a.md', 'zzz.md'] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.setSkillContext(WS, 's1', { repo_id: REPO, paths: ['big.md'] })).rejects.toMatchObject({ statusCode: 400 });
    expect(writes).toEqual([]);
    await service.setSkillContext(WS, 's1', { repo_id: REPO, paths: ['a.md', 'a.md'] });
    expect(writes).toEqual([['a.md']]);
  });

  it('AC-23 skipped reasons are reported and excluded from the total', async () => {
    const { service } = build({
      reads: { 'b.md': { ok: false, reason: 'too_large' }, 'c.md': { ok: false, reason: 'unreadable' } },
    });
    const tab = await service.getAgentContext(WS, 'a1', REPO);
    expect(tab.items.map((i) => [i.status, i.reason])).toEqual([
      ['included', null],
      ['skipped', 'too_large'],
      ['skipped', 'unreadable'],
      ['included', null],
    ]);
    expect(tab.total_tokens).toBe('text of a.md'.length + 'text of d.md'.length);
  });

  it('AC-30 a repo without a clone skips every document as not_found in the run', async () => {
    const { service } = build();
    const run = await service.resolveForRun({ workspaceId: WS, agentId: 'a1', repo: { id: REPO, clonePath: null } });
    expect(run.docs).toEqual([]);
    expect(run.snapshot.documents.every((d) => d.status === 'skipped' && d.reason === 'not_found' && d.text === null)).toBe(true);
    expect(run.snapshot.total_tokens).toBe(0);
  });

  it('AC-3 list answers repo_not_cloned (409) when discovery reports no clone', async () => {
    const { service } = build({ discovered: null });
    await expect(service.listDocuments(WS, REPO)).rejects.toMatchObject({ statusCode: 409, code: 'repo_not_cloned' });
  });
});
