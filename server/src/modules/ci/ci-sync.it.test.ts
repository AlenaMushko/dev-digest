import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as t from '../../db/schema.js';
import { ciApp, describeDocker, get, post, seedAgent, seedInstallation, seedRepo, startCiWorld, type CiWorld } from '../../../test/helpers/ci-it.js';
import { ghFor, syncUntilIdle, ciRunRows, type Attempt } from '../../../test/helpers/ci-sync.js';
import { FakeCiGitHub, HEAD_SHA, REPO, REPO_ID, artifactOf, httpError, zipOf } from '../../../test/helpers/ci.js';
import { attributeRun, type AttributionCandidate } from './service/attribution.js';
import { MAX_ARTIFACT_ZIP_BYTES, RESULT_FILE } from './runner/constants.js';

const FP = 'c'.repeat(64);
const day = (d: string) => new Date(`2026-12-${d}T00:00:00Z`);

describe('attributeRun (AC-109)', () => {
  const cand = (o: Partial<AttributionCandidate> = {}): AttributionCandidate => ({
    installationId: 'i1', agentId: 'a1', agentSlug: 'security-reviewer', configFingerprint: FP, activatedAt: day('10'), supersededAt: null, ...o,
  });
  const art = artifactOf();
  it('AC-109: slug, fingerprint and window all match → confirmed', () => {
    expect(attributeRun(art, day('12'), [cand()])).toEqual({ attribution: 'confirmed', installationId: 'i1', agentId: 'a1' });
  });
  it.each([
    ['slug differs', cand({ agentSlug: 'other' }), day('12')],
    ['fingerprint differs', cand({ configFingerprint: 'd'.repeat(64) }), day('12')],
    ['run before activated_at', cand(), day('09')],
    ['run at superseded_at (exclusive)', cand({ supersededAt: day('12') }), day('12')],
    ['no activated_at', cand({ activatedAt: null }), day('12')],
  ])('AC-109: %s → unattributed, never another agent', (_n, c, at) => {
    expect(attributeRun(art, at, [c])).toEqual({ attribution: 'unattributed', installationId: null, agentId: null });
  });
  it('AC-109: a replaced installation whose window contains the run still attributes it', () => {
    const old = cand({ installationId: 'old', agentId: 'ax', agentSlug: 'old-agent', configFingerprint: 'd'.repeat(64), activatedAt: day('01'), supersededAt: day('10') });
    const r = attributeRun(artifactOf({ agent: 'old-agent', config_fingerprint: 'd'.repeat(64) }), day('05'), [cand(), old]);
    expect(r).toMatchObject({ attribution: 'confirmed', agentId: 'ax' });
  });
  it('AC-109: when several candidates qualify none is guessed — the matching one is chosen', () => {
    const other = cand({ installationId: 'i2', agentId: 'a2', agentSlug: 'other', configFingerprint: 'e'.repeat(64) });
    expect(attributeRun(art, day('12'), [other, cand()]).agentId).toBe('a1');
  });
});

describeDocker('Export to CI: pull sync (Testcontainers pg)', () => {
  let w: CiWorld;
  let agentId: string;
  let instId: string;
  beforeAll(async () => {
    w = await startCiWorld();
    await seedRepo(w);
  });
  afterAll(async () => w?.pg.stop());
  beforeEach(async () => {
    await w.db.delete(t.ciRuns);
    await w.db.delete(t.agentRuns);
    await w.db.delete(t.ciInstallations);
    const a = await seedAgent(w, { name: `Sync Agent` });
    agentId = a.id;
    const inst = await seedInstallation(w, a.id, { status: 'active', agentSlug: 'security-reviewer', configFingerprint: FP, activatedAt: day('10'), syncCursor: day('11'), exportedFingerprint: 'x', appliedFingerprint: 'x' });
    instId = inst.id;
  });

  const sync = (gh: FakeCiGitHub) => syncUntilIdle(w, gh);
  const rows = () => ciRunRows(w);
  const one = async () => {
    const got = await rows();
    expect(got.length, 'expected an ingested CI run').toBeGreaterThan(0);
    return got[0]!;
  };
  const A = (over: Partial<Attempt> = {}): Attempt => ({ runId: 9001, attempt: 1, created: '2026-12-17T10:00:00Z', ...over });

  describe('ingest (AC-74, AC-93)', () => {
    it('AC-74: writes agent_runs source=ci, pr_id=null, status=execution status, agent from the installation, and a 1:1 ci_runs row', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: { findings_count: 2, cost_usd: 0.5, verdict: 'fail', blockers: 1 } })])));
      const r = await one();
      expect(r.run).toMatchObject({ source: 'ci', prId: null, status: 'completed', agentId, workspaceId: w.workspaceId });
      expect(r.ci).toMatchObject({ ciInstallationId: instId, repoGithubId: REPO_ID, workflowRunId: 9001, runAttempt: 1, prNumber: 7, headSha: HEAD_SHA, verdict: 'fail', executionStatus: 'completed', attribution: 'confirmed', agentSlug: 'security-reviewer' });
      expect(r.run.costUsd).toBe(0.5);
      expect(r.run.findingsCount).toBe(2);
    });

    it('AC-93: agent_runs.status is only ever completed, failed or skipped', async () => {
      await sync(new FakeCiGitHub(ghFor([
        A({ runId: 1 }),
        A({ runId: 2, artifact: 'none', conclusion: 'failure' }),
        A({ runId: 3, artifact: 'none', conclusion: 'success' }),
        A({ runId: 4, artifact: { execution_status: 'skipped', verdict: null, error_code: 'fork_pr' } }),
      ])));
      const statuses = (await rows()).map((r) => r.run.status);
      expect(statuses).toHaveLength(4);
      for (const s of statuses) expect(['completed', 'failed', 'skipped']).toContain(s);
      expect(statuses).not.toContain('running');
      expect(statuses).not.toContain('done');
    });

    it('AC-74: an unattributed run keeps agent_id null and is stored as unattributed, never assigned to another agent', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: { agent: 'someone-else' } })])));
      const r = await one();
      expect(r.run.agentId).toBeNull();
      expect(r.ci).toMatchObject({ attribution: 'unattributed', ciInstallationId: null });
    });
  });

  describe('idempotency and attempts (AC-71, AC-72, AC-110, AC-70)', () => {
    it('AC-71: syncing the same attempt again creates no rows, changes no cost and makes no per-attempt API call', async () => {
      const opts = ghFor([A({ artifact: { cost_usd: 1.25, findings_count: 3, verdict: 'pass' } })]);
      await sync(new FakeCiGitHub(opts));
      const first = await rows();
      const gh2 = new FakeCiGitHub(opts);
      await sync(gh2);
      const second = await rows();
      expect(second).toHaveLength(1);
      expect(second[0]!.run.id).toBe(first[0]!.run.id);
      expect(second[0]!.run.costUsd).toBe(1.25);
      expect(gh2.callsOf('getWorkflowRunAttempt')).toHaveLength(0);
      expect(gh2.callsOf('downloadArtifact')).toHaveLength(0);
    });

    it('AC-72: a re-run (new attempt) is stored as a separate CI run next to attempt 1', async () => {
      await sync(new FakeCiGitHub(ghFor([A()])));
      await sync(new FakeCiGitHub(ghFor([A(), A({ attempt: 2 })])));
      const got = await rows();
      expect(got.map((r) => r.ci.runAttempt).sort()).toEqual([1, 2]);
      expect(new Set(got.map((r) => r.run.id)).size).toBe(2);
    });

    it('AC-110: a re-run of a workflow run created before the installation cursor is ingested once', async () => {
      await w.db.update(t.ciInstallations).set({ syncCursor: day('16') }).where(eq(t.ciInstallations.id, instId));
      const old = A({ created: '2026-12-12T10:00:00Z' });
      await sync(new FakeCiGitHub(ghFor([old])));
      await sync(new FakeCiGitHub(ghFor([old, A({ created: '2026-12-12T10:00:00Z', attempt: 2 })])));
      await sync(new FakeCiGitHub(ghFor([old, A({ created: '2026-12-12T10:00:00Z', attempt: 2 })])));
      expect((await rows()).map((r) => r.ci.runAttempt).sort()).toEqual([1, 2]);
    });

    it('AC-70: reads every page of runs, and the scan window starts at min(cursor, now - 30 days)', async () => {
      const second = ghFor([A({ runId: 2, created: '2026-12-16T10:00:00Z' })]).runPages![0] as never;
      const first = { ...(ghFor([A({ runId: 1 })]).runPages![0] as object), has_more: true } as never;
      const base = ghFor([A({ runId: 1 }), A({ runId: 2, created: '2026-12-16T10:00:00Z' })]);
      const gh = new FakeCiGitHub({ ...base, runPages: [first, second] });
      await sync(gh);
      const lists = gh.callsOf('listWorkflowRuns').map((c) => c.args[1] as { page: number; createdFrom: string; workflowFile: string });
      expect(lists.map((l) => l.page)).toEqual([1, 2]);
      expect(lists[0]!.workflowFile).toContain('devdigest-review.yml');
      expect(new Date(lists[0]!.createdFrom).getTime()).toBeLessThanOrEqual(Date.now() - 29 * 86_400_000);
      expect((await rows()).map((r) => r.ci.workflowRunId).sort()).toEqual([1, 2]);
    });

    it('AC-70: a cursor older than 30 days wins over now-30d (min)', async () => {
      const old = new Date(Date.now() - 60 * 86_400_000);
      await w.db.update(t.ciInstallations).set({ syncCursor: old }).where(eq(t.ciInstallations.id, instId));
      const gh = new FakeCiGitHub(ghFor([]));
      await sync(gh);
      const from = new Date((gh.callsOf('listWorkflowRuns')[0]!.args[1] as { createdFrom: string }).createdFrom).getTime();
      expect(from).toBeLessThanOrEqual(old.getTime() + 1000);
    });
  });

  describe('atomicity (AC-73)', () => {
    it('AC-73: when the ci_runs insert fails, no agent_runs row remains', async () => {
      await w.db.execute(sql.raw(`CREATE OR REPLACE FUNCTION ci_force_fail() RETURNS trigger AS $$ BEGIN IF NEW.run_attempt = 77 THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`));
      await w.db.execute(sql.raw(`CREATE TRIGGER ci_force_fail BEFORE INSERT ON ci_runs FOR EACH ROW EXECUTE FUNCTION ci_force_fail()`));
      try {
        await sync(new FakeCiGitHub(ghFor([A({ attempt: 1 }), A({ attempt: 77 })])));
        // Positive control: the healthy attempt is ingested, the failing one leaves nothing behind.
        expect((await rows()).map((x) => x.ci.runAttempt)).toEqual([1]);
        const orphan = await w.db.select().from(t.agentRuns).where(eq(t.agentRuns.source, 'ci'));
        expect(orphan).toHaveLength(1);
      } finally {
        await w.db.execute(sql.raw('DROP TRIGGER IF EXISTS ci_force_fail ON ci_runs'));
      }
    });
  });

  describe('missing, expired and invalid artifacts (AC-75..AC-79)', () => {
    it('AC-75: no artifact and a success/skipped GitHub conclusion → skipped/artifact_missing, verdict null', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: 'none', conclusion: 'success' })])));
      const r = await one();
      expect(r.ci).toMatchObject({ executionStatus: 'skipped', errorCode: 'artifact_missing', verdict: null });
      expect(r.run.status).toBe('skipped');
    });

    it('AC-75: no artifact and any other conclusion → failed/artifact_missing', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: 'none', conclusion: 'failure' })])));
      expect((await one()).ci).toMatchObject({ executionStatus: 'failed', errorCode: 'artifact_missing', verdict: null });
    });

    it('AC-76: an expired artifact → failed/artifact_expired, verdict null', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: 'expired' })])));
      expect((await one()).ci).toMatchObject({ executionStatus: 'failed', errorCode: 'artifact_expired', verdict: null });
    });

    it('AC-77: a zip over 1 MiB → failed/artifact_invalid with no metrics from the artifact', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: new Uint8Array(MAX_ARTIFACT_ZIP_BYTES + 1) })])));
      const r = await one();
      expect(r.ci).toMatchObject({ executionStatus: 'failed', errorCode: 'artifact_invalid', verdict: null });
      expect(r.run.findingsCount).toBeNull();
      expect(r.run.costUsd).toBeNull();
    });

    it.each([
      ['invalid JSON', zipOf({ [RESULT_FILE]: 'not json' })],
      ['a JSON that fails the schema', zipOf({ [RESULT_FILE]: JSON.stringify({ schema_version: 1 }) })],
      ['an extra zip entry', zipOf({ [RESULT_FILE]: JSON.stringify(artifactOf()), 'x.txt': 'y' })],
      ['a 256 MiB decompression bomb', zipOf({ [RESULT_FILE]: new Uint8Array(256 * 1024 * 1024) }, 9)],
    ])('AC-77: %s → failed/artifact_invalid, no metrics', async (_n, bytes) => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: bytes })])));
      const r = await one();
      expect(r.ci).toMatchObject({ executionStatus: 'failed', errorCode: 'artifact_invalid', verdict: null });
      expect(r.run.findingsCount).toBeNull();
    });

    it('AC-79: a completed artifact with a null verdict is artifact_invalid with verdict null — never pass', async () => {
      const bytes = zipOf({ [RESULT_FILE]: JSON.stringify({ ...artifactOf(), verdict: null }) });
      await sync(new FakeCiGitHub(ghFor([A({ artifact: bytes })])));
      const r = await one();
      expect(r.ci.verdict).toBeNull();
      expect(r.ci).toMatchObject({ errorCode: 'artifact_invalid', executionStatus: 'failed' });
    });

    it.each([
      ['repository id', { repository_id: 1 }],
      ['workflow run id', { workflow_run_id: 123 }],
      ['run attempt', { run_attempt: 5 }],
      ['PR number', { pr_number: 99 }],
      ['head sha', { head_sha: 'd'.repeat(40) }],
    ])('AC-78: an artifact whose %s differs from the GitHub run → failed/artifact_mismatch, no metrics', async (_n, override) => {
      const bytes = zipOf({ [RESULT_FILE]: JSON.stringify(artifactOf({ workflow_run_id: 9001, run_attempt: 1, findings_count: 9, cost_usd: 9, ...override })) });
      await sync(new FakeCiGitHub(ghFor([A({ artifact: bytes })])));
      const r = await one();
      expect(r.ci).toMatchObject({ executionStatus: 'failed', errorCode: 'artifact_mismatch', verdict: null });
      expect(r.run.findingsCount).toBeNull();
      expect(r.run.costUsd).toBeNull();
    });
  });

  describe('concurrency and rate limits (AC-80, AC-81)', () => {
    it('AC-80: a second POST /ci/sync while one runs returns in_progress and starts no second scan', async () => {
      const gh = new FakeCiGitHub({ ...ghFor([A()]), listDelayMs: 600 });
      const app = await ciApp(w, gh);
      try {
        const first = await post(app, '/ci/sync');
        const second = await post(app, '/ci/sync');
        expect(second.json.status).toBe('in_progress');
        expect([first.json.status, second.json.status]).toContain('in_progress');
        for (let i = 0; i < 100 && (await get(app, '/ci/sync')).json.status === 'in_progress'; i++) await new Promise((r) => setTimeout(r, 50));
        expect(gh.callsOf('listWorkflowRuns')).toHaveLength(1);
      } finally {
        await app.close();
      }
    });

    it('AC-81: a rate limit stops the sync, keeps committed runs, reports rate_limited with reset_at and does not move the cursor', async () => {
      const reset = Math.floor(Date.now() / 1000) + 3600;
      const base = ghFor([A({ runId: 1, created: '2026-12-17T10:00:00Z' })]);
      const p1 = { ...(base.runPages![0] as object), has_more: true } as never;
      const limited = httpError(403, 'API rate limit exceeded', [], { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) });
      const [before] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, instId));
      const s = await sync(new FakeCiGitHub({ ...base, runPages: [p1, limited] }));
      expect(s.status).toBe('rate_limited');
      expect(new Date(s.reset_at!).getTime()).toBe(reset * 1000);
      expect(await rows()).toHaveLength(1);
      const [after] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, instId));
      expect(after!.syncCursor?.getTime()).toBe(before!.syncCursor?.getTime());
    });

    it('AC-81: the run that was skipped by the rate limit is ingested exactly once by the next sync', async () => {
      const reset = Math.floor(Date.now() / 1000) + 3600;
      const both = ghFor([A({ runId: 1 }), A({ runId: 2, created: '2026-12-16T10:00:00Z' })]);
      const only1 = ghFor([A({ runId: 1 })]);
      const limited = httpError(429, 'rate limited', [], { 'retry-after': '3600', 'x-ratelimit-reset': String(reset) });
      await sync(new FakeCiGitHub({ ...only1, runPages: [{ ...(only1.runPages![0] as object), has_more: true } as never, limited] }));
      await sync(new FakeCiGitHub(both));
      expect((await rows()).map((r) => r.ci.workflowRunId).sort()).toEqual([1, 2]);
    });
  });

  describe('transient failures and pending attempts (AC-111)', () => {
    it('AC-111: a transient 5xx on an attempt stores nothing for it and the next sync ingests it exactly once', async () => {
      const ok = A({ runId: 1 });
      const flaky = A({ runId: 2, created: '2026-12-16T10:00:00Z' });
      const opts = ghFor([ok, flaky]);
      await sync(new FakeCiGitHub({ ...opts, attempts: { ...opts.attempts, '2:1': httpError(502, 'bad gateway') } }));
      expect((await rows()).map((r) => r.ci.workflowRunId)).toEqual([1]);
      const [mid] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, instId));
      expect(mid!.syncCursor!.getTime()).toBeLessThanOrEqual(new Date('2026-12-16T10:00:00Z').getTime());
      await sync(new FakeCiGitHub(opts));
      await sync(new FakeCiGitHub(opts));
      expect((await rows()).map((r) => r.ci.workflowRunId).sort()).toEqual([1, 2]);
    });

    it('AC-111: a failed artifact download stores nothing and is retried', async () => {
      const opts = ghFor([A()]);
      await sync(new FakeCiGitHub({ ...opts, downloads: { 90011: new Error('ECONNRESET') } }));
      expect(await rows()).toHaveLength(0);
      await sync(new FakeCiGitHub(opts));
      expect(await rows()).toHaveLength(1);
    });

    it('AC-111: an attempt that is not completed yet is pending: nothing stored, cursor does not pass it, ingested once completed', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ status: 'in_progress', conclusion: undefined as never, artifact: 'none' })])));
      expect(await rows()).toHaveLength(0);
      const [mid] = await w.db.select().from(t.ciInstallations).where(eq(t.ciInstallations.id, instId));
      expect(mid!.syncCursor!.getTime()).toBeLessThanOrEqual(new Date('2026-12-17T10:00:00Z').getTime());
      await sync(new FakeCiGitHub(ghFor([A()])));
      expect(await rows()).toHaveLength(1);
    });
  });

  describe('append-only history (AC-95)', () => {
    it('AC-95: an ingested run is not changed or deleted when its artifact or workflow run later disappears', async () => {
      await sync(new FakeCiGitHub(ghFor([A({ artifact: { cost_usd: 0.75, findings_count: 4, verdict: 'fail', blockers: 1 } })])));
      const before = await one();
      await sync(new FakeCiGitHub(ghFor([A({ artifact: 'expired' })])));
      await sync(new FakeCiGitHub(ghFor([])));
      const after = await rows();
      expect(after).toHaveLength(1);
      expect(after[0]!.run).toEqual(before!.run);
      expect(after[0]!.ci).toEqual(before!.ci);
    });
  });

  describe('attribution through sync (AC-109)', () => {
    it('AC-109: a replaced installation attributes old runs inside its window; others stay unattributed', async () => {
      const oldAgent = await seedAgent(w, { name: 'Old Agent' });
      await seedInstallation(w, oldAgent.id, { repo: REPO, status: 'replaced', agentSlug: 'old-agent', configFingerprint: 'd'.repeat(64), activatedAt: day('01'), supersededAt: day('10') });
      const runs: Attempt[] = [
        A({ runId: 11, created: '2026-12-05T10:00:00Z', artifact: { agent: 'old-agent', config_fingerprint: 'd'.repeat(64) } }),
        A({ runId: 12, created: '2026-12-12T10:00:00Z', artifact: { agent: 'security-reviewer', config_fingerprint: FP } }),
        A({ runId: 13, created: '2026-12-12T11:00:00Z', artifact: { agent: 'security-reviewer', config_fingerprint: 'e'.repeat(64) } }),
        A({ runId: 14, created: '2026-12-05T11:00:00Z', artifact: { agent: 'security-reviewer', config_fingerprint: FP } }),
        A({ runId: 15, created: '2026-12-10T00:00:00Z', artifact: { agent: 'old-agent', config_fingerprint: 'd'.repeat(64) } }),
      ];
      await sync(new FakeCiGitHub(ghFor(runs)));
      const by = Object.fromEntries((await rows()).map((r) => [r.ci.workflowRunId, r]));
      for (const id of [11, 12, 13, 14, 15]) expect(by[id], `run ${id} ingested`).toBeDefined();
      expect(by[11]!.run.agentId).toBe(oldAgent.id);
      expect(by[11]!.ci.attribution).toBe('confirmed');
      expect(by[12]!.run.agentId).toBe(agentId);
      for (const id of [13, 14, 15]) {
        expect(by[id]!.ci.attribution, `run ${id}`).toBe('unattributed');
        expect(by[id]!.run.agentId, `run ${id}`).toBeNull();
      }
    });
  });
});
