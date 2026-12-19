import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import * as t from '../../db/schema.js';
import {
  ciApp, describeDocker, errCode, exportBody, post, seedAgent, seedInstallation, seedRepo, startCiWorld,
  type CiWorld,
} from '../../../test/helpers/ci-it.js';
import { FakeCiGitHub, REPO, SENTINEL_GH_TOKEN, SENTINEL_LLM_KEY, httpError } from '../../../test/helpers/ci.js';

const SECRETS = { GITHUB_TOKEN: SENTINEL_GH_TOKEN, OPENAI_API_KEY: SENTINEL_LLM_KEY };

describeDocker('Export to CI: preflight, preview and PR export (Testcontainers pg)', () => {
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

  const call = async (gh: FakeCiGitHub, url: string, body: unknown, secrets: Record<string, string | undefined> = SECRETS) => {
    const app = await ciApp(w, gh, secrets);
    try {
      return await post(app, url, body);
    } finally {
      await app.close();
    }
  };
  const installations = () => w.db.select().from(t.ciInstallations);
  const first = (gh: FakeCiGitHub) => {
    const c = gh.callsOf('commitFilesFastForward')[0];
    expect(c, 'expected a commitFilesFastForward call').toBeDefined();
    return c!;
  };
  const firstRow = async () => {
    const rows = await installations();
    expect(rows.length, 'expected a stored installation').toBeGreaterThan(0);
    return rows[0]!;
  };

  describe('workspace and provider guards', () => {
    it.each(['/ci/preflight', '/export-ci/preview', '/export-ci', '/export-ci/zip', '/ci/update'])(
      'AC-4: %s names a repository outside the workspace → 404 repo_not_in_workspace and no GitHub call',
      async (suffix) => {
        const a = await seedAgent(w);
        const gh = new FakeCiGitHub();
        const body = suffix === '/ci/update' ? {} : exportBody({ repo: 'stranger/other' });
        const r = await call(gh, `/agents/${a.id}${suffix}`, body);
        if (suffix !== '/ci/update') {
          expect(r.status).toBe(404);
          expect(errCode(r)).toBe('repo_not_in_workspace');
          expect(gh.calls).toHaveLength(0);
        } else {
          expect(r.status).toBeLessThan(500); // update iterates stored installations only
          expect(gh.writes).toHaveLength(0);
        }
        expect(await installations()).toHaveLength(0);
      },
    );

    it('AC-4: a repository that belongs to another workspace is also rejected', async () => {
      const [ws2] = await w.db.insert(t.workspaces).values({ name: 'other' }).returning();
      await seedRepo(w, 'theirs/secret', ws2!.id);
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci/preview`, exportBody({ repo: 'theirs/secret' }));
      expect(errCode(r)).toBe('repo_not_in_workspace');
      expect(gh.calls).toHaveLength(0);
    });

    it('AC-7: an anthropic agent: preflight answers provider_unsupported, the rest 422 with no snapshot, GitHub call or installation', async () => {
      const a = await seedAgent(w, { provider: 'anthropic' });
      const gh = new FakeCiGitHub();
      const pf = await call(gh, `/agents/${a.id}/ci/preflight`, exportBody());
      expect(pf.json.error_code).toBe('provider_unsupported');
      expect(pf.json.secrets).toEqual([]);
      for (const url of ['/export-ci/preview', '/export-ci', '/export-ci/zip', '/ci/update']) {
        const r = await call(gh, `/agents/${a.id}${url}`, exportBody());
        expect(r.status, url).toBe(422);
        expect(errCode(r), url).toBe('provider_unsupported');
      }
      expect(gh.writes).toHaveLength(0);
      expect(await installations()).toHaveLength(0);
    });
  });

  describe('preflight (AC-5, AC-27, AC-94)', () => {
    it('AC-5: reports each check separately and can_open_pr false when branch write is missing', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ access: { permissions: { admin: false, maintain: false, push: false, triage: true, pull: true } } });
      const r = await call(gh, `/agents/${a.id}/ci/preflight`, exportBody());
      expect(r.status).toBe(200);
      expect(Object.keys(r.json.checks).sort()).toEqual(['actions_read', 'branch_write', 'pat_present', 'pr_create', 'repo_readable', 'workflow_write']);
      expect(r.json.checks.repo_readable).toBe('ok');
      expect(r.json.checks.pat_present).toBe('ok');
      expect(r.json.checks.branch_write).not.toBe('ok');
      expect(r.json.can_open_pr).toBe(false);
      expect(r.json.blocked_reason).toBeTruthy();
    });

    it('AC-5: no PAT → pat_present missing, can_open_pr false, no GitHub write', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/ci/preflight`, exportBody(), {});
      expect(r.json.checks.pat_present).toBe('missing');
      expect(r.json.can_open_pr).toBe(false);
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-5: a write-capable PAT on a readable repository allows the PR install', async () => {
      const a = await seedAgent(w);
      const r = await call(new FakeCiGitHub(), `/agents/${a.id}/ci/preflight`, exportBody());
      expect(r.json.can_open_pr).toBe(true);
      expect(r.json.default_branch).toBe('main');
    });

    it.each([
      ['configured', { secret: 'configured' as const }, 'configured'],
      ['missing on a user-owned repository', { secret: 'missing_404' as const }, 'missing'],
      ['unknown on a 404 for an organization-owned repository', { secret: 'missing_404' as const, access: { owner_type: 'Organization' as const } }, 'unknown'],
      ['unknown on any other response', { secret: 'other' as const }, 'unknown'],
      ['unknown when the lookup throws', { secret: httpError(403, 'denied') }, 'unknown'],
    ])('AC-27: secret state is %s', async (_n, opts, state) => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub(opts);
      const r = await call(gh, `/agents/${a.id}/ci/preflight`, exportBody());
      expect(r.json.secrets).toEqual([{ name: 'OPENAI_API_KEY', state }]);
      // Only presence metadata is read, only for the provider key.
      expect(gh.callsOf('getRepoSecretPresence').map((c) => c.args[1])).toEqual(['OPENAI_API_KEY']);
    });

    it('AC-94: lists exactly the provider key for openrouter and never ANTHROPIC_API_KEY', async () => {
      const a = await seedAgent(w, { provider: 'openrouter' });
      const r = await call(new FakeCiGitHub(), `/agents/${a.id}/ci/preflight`, exportBody());
      expect(r.json.secrets.map((s: { name: string }) => s.name)).toEqual(['OPENROUTER_API_KEY']);
      expect(JSON.stringify(r.json)).not.toContain('ANTHROPIC_API_KEY');
    });
  });

  describe('preview and validation (AC-13, AC-33, AC-34)', () => {
    it('AC-13: exports one file per linked skill and none for unlinked workspace skills', async () => {
      await w.db.insert(t.skills).values({ workspaceId: w.workspaceId, name: 'unlinked-skill', description: 'd', type: 'rubric', source: 'manual', body: 'NOPE' }).onConflictDoNothing();
      const a = await seedAgent(w, { skills: [{ name: 'linked-one', body: 'ONE' }, { name: 'linked-two', body: 'TWO' }] });
      const r = await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci/preview`, exportBody());
      const skillFiles = r.json.files.filter((f: { path: string }) => f.path.startsWith('.devdigest/skills/'));
      expect(skillFiles.map((f: { path: string }) => f.path).sort()).toEqual(['.devdigest/skills/linked-one.md', '.devdigest/skills/linked-two.md']);
      expect(JSON.stringify(r.json)).not.toContain('NOPE');
    });

    it('AC-33: an invalid final workflow → 422 workflow_invalid and nothing is written', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody({ workflow_yaml: 'on:\n  pull_request_target: {}\n' }));
      expect(r.status).toBe(422);
      expect(errCode(r)).toBe('workflow_invalid');
      expect(gh.writes).toHaveLength(0);
      expect(await installations()).toHaveLength(0);
    });

    it('AC-34: a stale expected_fingerprint → 409 snapshot_stale and nothing is written', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody({ expected_fingerprint: 'f'.repeat(64) }));
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('snapshot_stale');
      expect(gh.writes).toHaveLength(0);
      expect(await installations()).toHaveLength(0);
    });

    it('AC-34: the fingerprint returned by preview is accepted by export', async () => {
      const a = await seedAgent(w);
      const pv = await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci/preview`, exportBody());
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody({ expected_fingerprint: pv.json.fingerprint }));
      expect(r.status).toBe(200);
      expect(r.json.fingerprint).toBe(pv.json.fingerprint);
    });
  });

  describe('PR install (AC-35..AC-40)', () => {
    it('AC-35: one commit on devdigest/ci with every preview file byte-identical, and a PR titled "Add DevDigest CI review" to the default branch', async () => {
      const a = await seedAgent(w);
      const pv = await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci/preview`, exportBody());
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody({ expected_fingerprint: pv.json.fingerprint }));
      expect(r.status).toBe(200);
      const commits = gh.callsOf('commitFilesFastForward');
      expect(commits).toHaveLength(1);
      const payload = commits[0]!.args[1] as { branch: string; files: { path: string; contents: string }[] };
      expect(payload.branch).toBe('devdigest/ci');
      expect(payload.files.map((f) => f.path)).toEqual(pv.json.files.map((f: { path: string }) => f.path));
      expect(payload.files.map((f) => f.contents)).toEqual(pv.json.files.map((f: { contents: string }) => f.contents));
      const pr = gh.callsOf('openPullRequest');
      expect(pr).toHaveLength(1);
      expect(pr[0]!.args[1]).toMatchObject({ title: 'Add DevDigest CI review', head: 'devdigest/ci', base: 'main' });
    });

    it('AC-35: a hand-edited workflow is committed byte-identically', async () => {
      const a = await seedAgent(w);
      const edited = 'on:\n  pull_request:\n    types: [opened]\njobs:\n  x:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo edited\n';
      const gh = new FakeCiGitHub();
      await call(gh, `/agents/${a.id}/export-ci`, exportBody({ workflow_yaml: edited }));
      const files = (first(gh).args[1] as { files: { path: string; contents: string }[] }).files;
      expect(files.find((f) => f.path === '.github/workflows/devdigest-review.yml')!.contents).toBe(edited);
    });

    it('AC-36: only refs/heads/devdigest/ci is ever written', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      await call(gh, `/agents/${a.id}/export-ci`, exportBody());
      const branches = gh.callsOf('commitFilesFastForward').map((c) => (c.args[1] as { branch: string }).branch);
      expect(branches.length).toBeGreaterThan(0);
      expect(new Set(branches)).toEqual(new Set(['devdigest/ci']));
    });

    it('AC-36: a base branch named devdigest/ci → 422 invalid_base and no write', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody({ base: 'devdigest/ci' }));
      expect(r.status).toBe(422);
      expect(errCode(r)).toBe('invalid_base');
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-37: stores pending_pr with PR url and number, commit sha, agent version, format version and fingerprint', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ openPrNumber: 31 });
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody());
      expect(r.json.pr_url).toContain('/pull/31');
      const row = await firstRow();
      expect(row).toMatchObject({ status: 'pending_pr', prNumber: 31, agentVersion: a.version, workflowFormatVersion: 1, agentId: a.id, repo: REPO });
      expect(row!.prUrl).toBe(r.json.pr_url);
      expect(row!.lastCommitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(row!.exportedFingerprint).toBe(r.json.fingerprint);
      expect(Object.keys(row!.exportedFiles ?? {}).length).toBe(r.json.files.length);
    });

    it.each([[401, 'github_unauthorized'], [403, 'github_forbidden'], [404, 'github_not_found'], [409, 'branch_moved'], [422, 'github_rejected']])(
      'AC-38: GitHub %i on the commit step → %s and no pending_pr/manual/active installation',
      async (status, code) => {
        const a = await seedAgent(w);
        const gh = new FakeCiGitHub({ commitResult: httpError(status, 'rejected') });
        const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody());
        expect(errCode(r)).toBe(code);
        expect(r.json.error.message).toBeTruthy();
        const bad = (await installations()).filter((i) => ['pending_pr', 'manual', 'active'].includes(i.status ?? ''));
        expect(bad).toHaveLength(0);
        expect(gh.callsOf('openPullRequest')).toHaveLength(0);
      },
    );

    it('AC-39: a failed PR creation after the commit stores error/pr_create_failed with the commit sha', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ openPrError: httpError(422, 'pr failed') });
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody());
      expect(errCode(r)).toBe('pr_create_failed');
      const row = await firstRow();
      expect(row).toMatchObject({ status: 'error', errorCode: 'pr_create_failed' });
      expect(row!.lastCommitSha).toMatch(/^[0-9a-f]{40}$/);
    });

    it('AC-39: the retry opens or finds the PR without creating another commit', async () => {
      const a = await seedAgent(w);
      const failing = new FakeCiGitHub({ openPrError: httpError(422, 'pr failed') });
      await call(failing, `/agents/${a.id}/export-ci`, exportBody());
      const errRow = await firstRow();
      const retry = new FakeCiGitHub({ heads: { 'devdigest/ci': errRow!.lastCommitSha! }, existingPr: { url: 'https://github.com/acme/widgets/pull/44', number: 44 } });
      const r = await call(retry, `/agents/${a.id}/export-ci`, exportBody());
      expect(r.status).toBe(200);
      expect(retry.callsOf('commitFilesFastForward')).toHaveLength(0);
      const row = await firstRow();
      expect(row).toMatchObject({ status: 'pending_pr', prNumber: 44 });
    });

    it('AC-40: a second export for the same repository while one is running → 409 export_in_progress', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub({ commitDelayMs: 400 });
      const app = await ciApp(w, gh, SECRETS);
      try {
        const [one, two] = await Promise.all([
          post(app, `/agents/${a.id}/export-ci`, exportBody()),
          (async () => { await new Promise((r) => setTimeout(r, 80)); return post(app, `/agents/${a.id}/export-ci`, exportBody()); })(),
        ]);
        expect([one.status, two.status].sort()).toEqual([200, 409]);
        const loser = one.status === 409 ? one : two;
        expect(errCode(loser)).toBe('export_in_progress');
        expect(gh.callsOf('commitFilesFastForward')).toHaveLength(1);
      } finally {
        await app.close();
      }
    });

    it('AC-40: the lock is released after a failed export so a retry is not blocked', async () => {
      const a = await seedAgent(w);
      const bad = new FakeCiGitHub({ commitResult: httpError(403, 'no') });
      await call(bad, `/agents/${a.id}/export-ci`, exportBody());
      const r = await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci`, exportBody());
      expect(r.status).toBe(200);
    });
  });

  describe('replacement (AC-8, AC-9)', () => {
    it('AC-8: another agent already installed on the repository → 409 installation_exists, nothing written', async () => {
      const other = await seedAgent(w, { name: 'Other Agent' });
      await seedInstallation(w, other.id, { status: 'active' });
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      const r = await call(gh, `/agents/${a.id}/export-ci`, exportBody());
      expect(r.status).toBe(409);
      expect(errCode(r)).toBe('installation_exists');
      expect(gh.writes).toHaveLength(0);
    });

    it('AC-8: a replaced installation of another agent does not block the export', async () => {
      const other = await seedAgent(w, { name: 'Old Agent' });
      await seedInstallation(w, other.id, { status: 'replaced' });
      const a = await seedAgent(w);
      expect((await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci`, exportBody())).status).toBe(200);
    });

    it('AC-9: confirm_replace marks the other installation replaced and leaves at most one non-replaced', async () => {
      const other = await seedAgent(w, { name: 'Other Agent 2' });
      const old = await seedInstallation(w, other.id, { status: 'active' });
      const a = await seedAgent(w);
      const r = await call(new FakeCiGitHub(), `/agents/${a.id}/export-ci`, exportBody({ confirm_replace: true }));
      expect(r.status).toBe(200);
      const rows = await installations();
      expect(rows.find((i) => i.id === old.id)!.status).toBe('replaced');
      expect(rows.filter((i) => i.repo === REPO && i.status !== 'replaced')).toHaveLength(1);
      expect(rows).toHaveLength(2); // replaced rows are kept as history
    });
  });

  describe('no secret values in exported files (AC-102)', () => {
    it('AC-102: PR files contain secret references only, never the key or PAT values', async () => {
      const a = await seedAgent(w);
      const gh = new FakeCiGitHub();
      await call(gh, `/agents/${a.id}/export-ci`, exportBody());
      const files = (first(gh).args[1] as { files: { path: string; contents: string }[] }).files;
      const all = files.map((f) => f.contents).join('\n');
      expect(all).toContain('${{ secrets.OPENAI_API_KEY }}');
      expect(all).toContain('${{ secrets.GITHUB_TOKEN }}');
      expect(all).not.toContain(SENTINEL_LLM_KEY);
      expect(all).not.toContain(SENTINEL_GH_TOKEN);
      expect(JSON.stringify(gh.callsOf('openPullRequest'))).not.toContain(SENTINEL_GH_TOKEN);
    });
  });
});
