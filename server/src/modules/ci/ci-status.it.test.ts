import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import * as t from '../../db/schema.js';
import { ciApp, describeDocker, exportBody, get, okJson, post, seedAgent, seedInstallation, seedRepo, startCiWorld, type CiWorld } from '../../../test/helpers/ci-it.js';
import { FakeCiGitHub, SENTINEL_GH_TOKEN, REPO } from '../../../test/helpers/ci.js';
import { evaluateInstallationStatus, type StatusInput } from './service/status.js';

const base: StatusInput = {
  current: 'pending_pr', replaced: false, remoteOperationFailed: false, baseFingerprint: null,
  exportedFingerprint: 'E', appliedFingerprint: null, currentFingerprint: 'E', openPr: true, zipOnly: false,
};
const ev = (o: Partial<StatusInput>) => evaluateInstallationStatus({ ...base, ...o });

describe('evaluateInstallationStatus precedence (R4)', () => {
  it('AC-51: an open PR whose base does not match yet is pending_pr, never active', () => {
    expect(ev({ baseFingerprint: null })).toBe('pending_pr');
  });
  it('AC-51: a ZIP-only installation is manual, never active', () => {
    expect(ev({ openPr: false, zipOnly: true, current: 'manual' })).toBe('manual');
  });
  it('AC-50: base equals exported → active', () => {
    expect(ev({ baseFingerprint: 'E' })).toBe('active');
  });
  it('AC-52: base equals applied but the current export differs → outdated', () => {
    expect(ev({ current: 'active', baseFingerprint: 'A', appliedFingerprint: 'A', exportedFingerprint: 'A', currentFingerprint: 'B', openPr: false })).toBe('outdated');
  });
  it('AC-53: base equals neither exported nor applied (and exists) → drifted', () => {
    expect(ev({ baseFingerprint: 'X', appliedFingerprint: 'A' })).toBe('drifted');
  });
  it('AC-53: a pending update whose base still equals applied is not drifted', () => {
    expect(ev({ baseFingerprint: 'A', appliedFingerprint: 'A', exportedFingerprint: 'E2', currentFingerprint: 'E2' })).not.toBe('drifted');
  });
  it('AC-53: replaced beats error beats drifted (R4 precedence)', () => {
    expect(ev({ replaced: true, remoteOperationFailed: true, baseFingerprint: 'X' })).toBe('replaced');
    expect(ev({ remoteOperationFailed: true, baseFingerprint: 'X' })).toBe('error');
  });
  it('AC-52: active (base == exported) loses to outdated only when base == applied (R4)', () => {
    expect(ev({ baseFingerprint: 'E', appliedFingerprint: 'E', currentFingerprint: 'E2', openPr: false })).toBe('outdated');
  });
});

describeDocker('Export to CI: installation status and update (Testcontainers pg)', () => {
  let w: CiWorld;
  beforeAll(async () => {
    w = await startCiWorld();
    await seedRepo(w);
    await seedRepo(w, 'acme/gadgets');
  });
  afterAll(async () => w?.pg.stop());
  beforeEach(async () => {
    await w.db.delete(t.ciRuns);
    await w.db.delete(t.ciInstallations);
  });

  const SECRETS = { GITHUB_TOKEN: SENTINEL_GH_TOKEN, OPENAI_API_KEY: 'k' };
  const withApp = async <T>(gh: FakeCiGitHub, fn: (app: Awaited<ReturnType<typeof ciApp>>) => Promise<T>) => {
    const app = await ciApp(w, gh, SECRETS);
    try {
      return await fn(app);
    } finally {
      await app.close();
    }
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  const row = async (id: string) => (await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, id)))[0]!;
  async function waitSync(app: Awaited<ReturnType<typeof ciApp>>) {
    await post(app, '/ci/sync');
    for (let i = 0; i < 100; i++) {
      const s = await get(app, '/ci/sync');
      if (s.json.status !== 'in_progress') return s.json;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('sync did not finish');
  }
  /** Exports through the API, then returns the committed files as they would sit on the base branch. */
  async function exportedAgent(over: Parameters<typeof seedAgent>[1] = {}) {
    const a = await seedAgent(w, over);
    const gh = new FakeCiGitHub();
    const r = await withApp(gh, (app) => post(app, `/agents/${a.id}/export-ci`, exportBody()));
    const c0 = gh.callsOf('commitFilesFastForward')[0];
    expect(c0, 'expected a commitFilesFastForward call').toBeDefined();
    const files = (c0!.args[1] as { files: { path: string; contents: string }[] }).files;
    const onBase = Object.fromEntries(files.map((f) => [`main:${f.path}`, enc(f.contents)]));
    return { a, inst: okJson(r).installation as { id: string }, onBase, files };
  }

  it('AC-50: when the base branch holds the exported files, sync makes the installation active with applied_fingerprint set', async () => {
    const { inst, onBase, files } = await exportedAgent();
    const before = await row(inst.id);
    const gh = new FakeCiGitHub({ files: onBase, runPages: [] });
    await withApp(gh, waitSync);
    const after = await row(inst.id);
    expect(after.status).toBe('active');
    expect(after.appliedFingerprint).toBe(before.exportedFingerprint);
    expect(gh.callsOf('getFileContents').length).toBe(files.length);
    expect(gh.writes).toHaveLength(0);
  });

  it('AC-51: while the PR is open and the base lacks the files, sync leaves pending_pr', async () => {
    const { inst } = await exportedAgent();
    await withApp(new FakeCiGitHub({ files: {}, runPages: [] }), waitSync);
    expect((await row(inst.id)).status).toBe('pending_pr');
  });

  it('AC-51: a ZIP-only installation stays manual after a sync that finds no files', async () => {
    const a = await seedAgent(w);
    await withApp(new FakeCiGitHub(), (app) => post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })));
    const [inst] = await w.db.select().from(t.ciInstallations);
    expect(inst, 'ZIP export must store an installation').toBeDefined();
    await withApp(new FakeCiGitHub({ files: {}, runPages: [] }), waitSync);
    expect((await row(inst!.id)).status).toBe('manual');
  });

  it('AC-53: base files that match neither exported nor applied fingerprint → drifted', async () => {
    const { inst, onBase } = await exportedAgent();
    const first = Object.keys(onBase)[0]!;
    await withApp(new FakeCiGitHub({ files: { ...onBase, [first]: enc('TAMPERED') }, runPages: [] }), waitSync);
    expect((await row(inst.id)).status).toBe('drifted');
  });

  it('AC-52: a skill-body edit that leaves agents.version unchanged makes an active installation outdated', async () => {
    const { a, inst, onBase } = await exportedAgent({ skills: [{ name: 'outdated-skill', body: 'v1' }] });
    await withApp(new FakeCiGitHub({ files: onBase, runPages: [] }), waitSync);
    expect((await row(inst.id)).status).toBe('active');
    const versionBefore = (await w.db.select({ version: t.agents.version }).from(t.agents).where(eq(t.agents.id, a.id)))[0]!.version;
    await w.db.update(t.skills).set({ body: 'v2 edited' }).where(eq(t.skills.name, 'outdated-skill'));
    const versionAfter = (await w.db.select({ version: t.agents.version }).from(t.agents).where(eq(t.agents.id, a.id)))[0]!.version;
    expect(versionAfter).toBe(versionBefore);
    const ov = await withApp(new FakeCiGitHub(), (app) => get(app, `/agents/${a.id}/ci`));
    expect(ov.json.installations.find((i: { id: string }) => i.id === inst.id).status).toBe('outdated');
  });

  it('AC-55: changing ci_fail_on of an agent with an active installation reports outdated and writes nothing to the repository', async () => {
    const { a, inst, onBase } = await exportedAgent({ ciFailOn: 'critical' });
    await withApp(new FakeCiGitHub({ files: onBase, runPages: [] }), waitSync);
    const gh = new FakeCiGitHub();
    const ov = await withApp(gh, async (app) => {
      const put = await app.inject({ method: 'PUT', url: `/agents/${a.id}`, payload: { ci_fail_on: 'never' } });
      expect(put.statusCode).toBe(200);
      return get(app, `/agents/${a.id}/ci`);
    });
    expect(ov.json.installations.find((i: { id: string }) => i.id === inst.id).status).toBe('outdated');
    expect(gh.writes).toHaveLength(0);
  });

  describe('Update CI config (AC-48)', () => {
    it('AC-48: re-exports every non-replaced installation with its stored options and workflow text, one result per repository', async () => {
      const a = await seedAgent(w);
      const stored = 'on:\n  pull_request:\n    types: [opened]\njobs:\n  r:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo stored\n';
      const i1 = await seedInstallation(w, a.id, { repo: REPO, status: 'active', workflowYaml: stored, options: { triggers: ['opened'], post_as: 'pr_comment', target: 'gha' } });
      const i2 = await seedInstallation(w, a.id, { repo: 'acme/gadgets', status: 'active', workflowYaml: stored, options: { triggers: ['opened'], post_as: 'pr_comment', target: 'gha' } });
      await seedInstallation(w, a.id, { repo: REPO, status: 'replaced' });
      const gh = new FakeCiGitHub();
      const r = await withApp(gh, (app) => post(app, `/agents/${a.id}/ci/update`, {}));
      expect(r.status).toBe(200);
      expect(r.json.total).toBe(2);
      expect(r.json.updated).toBe(2);
      expect(r.json.results.map((x: { installation_id: string }) => x.installation_id).sort()).toEqual([i1.id, i2.id].sort());
      for (const c of gh.callsOf('commitFilesFastForward')) {
        const files = (c.args[1] as { files: { path: string; contents: string }[] }).files;
        expect(files.find((f) => f.path === '.github/workflows/devdigest-review.yml')!.contents).toBe(stored);
      }
    });

    it('AC-48: one failing repository does not stop the others and is reported with its error code', async () => {
      const a = await seedAgent(w);
      await seedInstallation(w, a.id, { repo: REPO, status: 'active' });
      await seedInstallation(w, a.id, { repo: 'acme/gadgets', status: 'active' });
      const gh = new FakeCiGitHub({ failRepos: ['acme/gadgets'] });
      const r = await withApp(gh, (app) => post(app, `/agents/${a.id}/ci/update`, {}));
      expect(r.json).toMatchObject({ total: 2, updated: 1 });
      const bad = r.json.results.find((x: { repo: string }) => x.repo === 'acme/gadgets');
      expect(bad).toMatchObject({ ok: false });
      expect(bad.error_code).toBeTruthy();
      expect(r.json.results.find((x: { repo: string }) => x.repo === REPO).ok).toBe(true);
    });

    it('AC-48: an agent without installations updates nothing', async () => {
      const a = await seedAgent(w);
      const r = await withApp(new FakeCiGitHub(), (app) => post(app, `/agents/${a.id}/ci/update`, {}));
      expect(r.json).toMatchObject({ results: [], updated: 0, total: 0 });
    });
  });
});
