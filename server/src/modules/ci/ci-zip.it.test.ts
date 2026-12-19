import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { unzipSync } from 'fflate';
import * as t from '../../db/schema.js';
import { ciApp, describeDocker, errCode, exportBody, get, post, seedAgent, seedInstallation, seedRepo, startCiWorld, type CiWorld } from '../../../test/helpers/ci-it.js';
import { FakeCiGitHub, SENTINEL_GH_TOKEN, SENTINEL_LLM_KEY, sha256 } from '../../../test/helpers/ci.js';

const SECRETS = { GITHUB_TOKEN: SENTINEL_GH_TOKEN, OPENAI_API_KEY: SENTINEL_LLM_KEY };
const dec = new TextDecoder();

describeDocker('Export to CI: ZIP export (Testcontainers pg)', () => {
  let w: CiWorld;
  beforeAll(async () => {
    w = await startCiWorld();
    await seedRepo(w);
  });
  afterAll(async () => w?.pg.stop());
  beforeEach(async () => {
    await w.db.delete(t.ciRuns);
    await w.db.delete(t.ciInstallations);
  });

  const withApp = async <T>(gh: FakeCiGitHub, fn: (app: Awaited<ReturnType<typeof ciApp>>) => Promise<T>) => {
    const app = await ciApp(w, gh, SECRETS);
    try {
      return await fn(app);
    } finally {
      await app.close();
    }
  };
  const zipOfResponse = (r: { status: number; raw: Buffer; headers: Record<string, unknown> }) => {
    expect(r.status).toBe(200);
    expect(String(r.headers['content-type'])).toContain('application/zip');
    return unzipSync(new Uint8Array(r.raw));
  };
  const installations = () => w.db.select().from(t.ciInstallations);

  it('AC-41: returns application/zip with exactly one entry per preview file, named by path, bytes equal', async () => {
    const a = await seedAgent(w, { skills: [{ name: 'zip-skill', body: '# ZIP SKILL' }] });
    const gh = new FakeCiGitHub();
    const { pv, zip } = await withApp(gh, async (app) => ({
      pv: await post(app, `/agents/${a.id}/export-ci/preview`, exportBody()),
      zip: await post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })),
    }));
    expect(zip.status).toBe(200);
    expect(String(zip.headers['content-type'])).toContain('application/zip');
    const entries = zipOfResponse(zip);
    expect(Object.keys(entries)).toEqual(expect.arrayContaining(pv.json.files.map((f: { path: string }) => f.path)));
    expect(Object.keys(entries)).toHaveLength(pv.json.files.length);
    for (const f of pv.json.files as { path: string; contents: string }[]) expect(dec.decode(entries[f.path])).toBe(f.contents);
  });

  it('AC-41: the ZIP carries the same snapshot a PR install would commit (fingerprint-equal files)', async () => {
    const a = await seedAgent(w);
    const gh = new FakeCiGitHub();
    const { zip, pr } = await withApp(gh, async (app) => ({
      zip: await post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })),
      pr: await post(app, `/agents/${a.id}/export-ci/preview`, exportBody()),
    }));
    const entries = zipOfResponse(zip);
    expect(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, sha256(v)]))).toEqual(
      Object.fromEntries((pr.json.files as { path: string; contents: string }[]).map((f) => [f.path, sha256(f.contents)])),
    );
  });

  it('AC-41: a ZIP export makes no GitHub write', async () => {
    const a = await seedAgent(w);
    const gh = new FakeCiGitHub();
    const r = await withApp(gh, (app) => post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })));
    expect(r.status).toBe(200);
    expect(gh.writes).toHaveLength(0);
  });

  it('AC-42: a downloaded ZIP stores the installation as manual and never active', async () => {
    const a = await seedAgent(w);
    await withApp(new FakeCiGitHub(), (app) => post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })));
    const [row] = await installations();
    expect(row).toMatchObject({ status: 'manual', agentId: a.id });
    const ov = await withApp(new FakeCiGitHub(), (app) => get(app, `/agents/${a.id}/ci`));
    expect(ov.json.installations[0].status).toBe('manual');
  });

  it('AC-106: a ZIP deletes nothing; preview lists the recorded paths that are obsolete', async () => {
    const a = await seedAgent(w);
    await seedInstallation(w, a.id, { status: 'active', exportedFiles: { '.devdigest/skills/gone.md': sha256('x'), '.devdigest/memory.jsonl': sha256('') } });
    const gh = new FakeCiGitHub();
    const { pv } = await withApp(gh, async (app) => {
      await post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' }));
      return { pv: await post(app, `/agents/${a.id}/export-ci/preview`, exportBody()) };
    });
    expect(gh.writes).toHaveLength(0);
    expect(pv.json.obsolete_paths).toEqual(['.devdigest/skills/gone.md']);
  });

  it('AC-101: an unsafe stored skill name → 422 unsafe_snapshot_path on preview, export and ZIP, before any GitHub write', async () => {
    const a = await seedAgent(w, { skills: [] });
    const [sk] = await w.db.insert(t.skills).values({ workspaceId: w.workspaceId, name: '../../evil', description: 'd', type: 'rubric', source: 'manual', body: 'x' }).returning();
    await w.db.insert(t.agentSkills).values({ agentId: a.id, skillId: sk!.id, order: 0 });
    const gh = new FakeCiGitHub();
    for (const [url, body] of [['/export-ci/preview', exportBody()], ['/export-ci', exportBody()], ['/export-ci/zip', exportBody({ action: 'files' })]] as const) {
      const r = await withApp(gh, (app) => post(app, `/agents/${a.id}${url}`, body));
      expect(r.status, url).toBe(422);
      expect(errCode(r), url).toBe('unsafe_snapshot_path');
    }
    expect(gh.writes).toHaveLength(0);
    expect(await installations()).toHaveLength(0);
  });

  it('AC-101: an agent name full of path characters still yields only safe paths', async () => {
    const a = await seedAgent(w, { name: '../../Weird /\\ Name.yaml', skills: [] });
    const r = await withApp(new FakeCiGitHub(), (app) => post(app, `/agents/${a.id}/export-ci/preview`, exportBody()));
    expect(r.status).toBe(200);
    for (const f of r.json.files as { path: string }[]) {
      expect(f.path).not.toMatch(/(^|\/)\.\.?(\/|$)|\\|^\/|\/\//);
    }
    expect(r.json.files[0].path).toMatch(/^\.devdigest\/agents\/[a-z0-9-]+\.yaml$/);
  });

  it('AC-102: no ZIP entry contains the provider key, the PAT or any raw secret value', async () => {
    const a = await seedAgent(w);
    const zip = await withApp(new FakeCiGitHub(), (app) => post(app, `/agents/${a.id}/export-ci/zip`, exportBody({ action: 'files' })));
    const all = Object.values(zipOfResponse(zip)).map((b) => dec.decode(b)).join('\n');
    expect(all).toContain('${{ secrets.OPENAI_API_KEY }}');
    expect(all).not.toContain(SENTINEL_LLM_KEY);
    expect(all).not.toContain(SENTINEL_GH_TOKEN);
  });
});
