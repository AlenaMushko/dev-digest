import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import * as t from '../../db/schema.js';
import { ciApp, describeDocker, get, seedAgent, seedInstallation, seedRepo, startCiWorld, type CiWorld } from '../../../test/helpers/ci-it.js';
import { ghFor, syncUntilIdle, type Attempt } from '../../../test/helpers/ci-sync.js';
import { FakeCiGitHub, REPO } from '../../../test/helpers/ci.js';

const FP = 'c'.repeat(64);

describeDocker('Export to CI: read API and isolation (Testcontainers pg)', () => {
  let w: CiWorld;
  let agentId: string;
  beforeAll(async () => {
    w = await startCiWorld();
  });
  afterAll(async () => w?.pg.stop());
  beforeEach(async () => {
    await w.db.delete(t.ciRuns);
    await w.db.delete(t.agentRuns);
    await w.db.delete(t.ciInstallations);
    await w.db.delete(t.pullRequests);
    await seedRepo(w);
    const a = await seedAgent(w, { name: `Read Agent ${Math.random()}` });
    agentId = a.id;
    await seedInstallation(w, a.id, { status: 'active', agentSlug: 'security-reviewer', configFingerprint: FP, activatedAt: new Date('2026-12-10T00:00:00Z'), syncCursor: new Date('2026-12-11T00:00:00Z') });
  });

  const A = (over: Partial<Attempt> = {}): Attempt => ({ runId: 9001, attempt: 1, created: '2026-12-17T10:00:00Z', ...over });
  const runs = async (url = '/ci/runs') => {
    const app = await ciApp(w, new FakeCiGitHub());
    try {
      return await get(app, url);
    } finally {
      await app.close();
    }
  };

  it('AC-84: CI runs carry the fields the page shows (PR, repo, agent, statuses, error code, publish error, cost null)', async () => {
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([
      A({ runId: 1, artifact: { publish_status: 'failed', publish_error: '422 Unprocessable', cost_usd: null, findings_count: 2, verdict: 'fail', duration_ms: 3000 } }),
      A({ runId: 2, created: '2026-12-16T10:00:00Z', artifact: { execution_status: 'failed', verdict: null, error_code: 'diff_unavailable', findings_count: null, cost_usd: null } }),
    ])));
    const r = await runs();
    expect(r.status).toBe(200);
    const first = r.json.find((x: { workflow_run_id: number }) => x.workflow_run_id === 1);
    expect(first).toMatchObject({ pr_number: 7, repo_full_name: REPO, execution_status: 'completed', verdict: 'fail', publish_status: 'failed', publish_error: '422 Unprocessable', cost_usd: null, agent_deleted: false, attribution: 'confirmed', findings_count: 2 });
    expect(first.github_url).toContain('/actions/runs/1');
    const failed = r.json.find((x: { workflow_run_id: number }) => x.workflow_run_id === 2);
    expect(failed).toMatchObject({ execution_status: 'failed', error_code: 'diff_unavailable', verdict: null });
  });

  it('AC-84: newest first, 50 per page, keyset cursor with no duplicates or gaps across equal timestamps', async () => {
    const [inst] = await w.db.select().from(t.ciInstallations);
    const same = new Date('2026-12-17T10:00:00Z');
    for (let i = 0; i < 120; i++) {
      const [run] = await w.db.insert(t.agentRuns).values({ workspaceId: w.workspaceId, agentId, source: 'ci', status: 'completed', ranAt: i < 60 ? same : new Date(same.getTime() - i * 1000) }).returning();
      await w.db.insert(t.ciRuns).values({ ciInstallationId: inst!.id, agentRunId: run!.id, repoGithubId: 1, workflowRunId: i, runAttempt: 1, ranAt: run!.ranAt, executionStatus: 'completed', verdict: 'pass', attribution: 'confirmed', repoFullName: REPO });
    }
    const seen: string[] = [];
    let before: string | null = null;
    for (let page = 0; page < 5; page++) {
      const r = await runs(before ? `/ci/runs?before=${encodeURIComponent(before)}` : '/ci/runs');
      expect(r.status).toBe(200);
      if (r.json.length === 0) break;
      expect(r.json.length).toBeLessThanOrEqual(50);
      seen.push(...r.json.map((x: { id: string }) => x.id));
      const last = r.json[r.json.length - 1];
      before = `${last.ran_at}|${last.id}`;
    }
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
  });

  it('AC-84: an unattributed run has no agent name and attribution=unattributed', async () => {
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([A({ artifact: { agent: 'nobody' } })])));
    const row = (await runs()).json[0];
    expect(row).toBeDefined();
    expect(row).toMatchObject({ attribution: 'unattributed', agent_id: null, agent_deleted: false });
  });

  it('AC-84: GET /agents/:id/ci returns this agent\'s installations and only its own runs, newest first', async () => {
    const other = await seedAgent(w, { name: `Other ${Math.random()}` });
    await seedInstallation(w, other.id, { repo: 'acme/other', status: 'active', agentSlug: 'other-agent', configFingerprint: 'e'.repeat(64), activatedAt: new Date('2026-12-10T00:00:00Z') });
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([A({ runId: 1 }), A({ runId: 2, created: '2026-12-16T10:00:00Z' })])));
    const ov = await runs(`/agents/${agentId}/ci`);
    expect(ov.json.installations.every((i: { agent_id: string }) => i.agent_id === agentId)).toBe(true);
    expect(ov.json.runs.map((r: { workflow_run_id: number }) => r.workflow_run_id)).toEqual([1, 2]);
    const otherOv = await runs(`/agents/${other.id}/ci`);
    expect(otherOv.json.runs).toEqual([]);
  });

  it('AC-91: ingested CI runs never appear in the PR run history, active runs or the PR list aggregate', async () => {
    const [repo] = await w.db.select().from(t.repos).where(eq(t.repos.fullName, REPO));
    const [pr] = await w.db.insert(t.pullRequests).values({ workspaceId: w.workspaceId, repoId: repo!.id, number: 7, title: 'x', author: 'a', branch: 'f', base: 'main', headSha: 'deadbeef', additions: 1, deletions: 0, filesCount: 1, status: 'open' }).returning();
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([A({ artifact: { cost_usd: 5, findings_count: 3, verdict: 'fail', blockers: 1 } })])));
    expect((await runs('/ci/runs')).json).toHaveLength(1); // ingest really happened
    expect((await runs(`/pulls/${pr!.id}/runs`)).json).toEqual([]);
    expect((await runs(`/pulls/${pr!.id}/runs/active`)).json).toEqual([]);
    const list = await runs(`/repos/${repo!.id}/pulls`);
    const row = list.json.find((p: { id: string }) => p.id === pr!.id);
    expect(JSON.stringify(row)).not.toMatch(/"cost_usd":5\b/);
    expect(row.run_count ?? 0).toBe(0);
  });

  it('AC-112: deleting the agent keeps every run and the page shows the stored agent name flagged deleted', async () => {
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([A()])));
    const before = (await runs()).json[0];
    expect(before, 'ingested run visible').toBeDefined();
    const del = await ciApp(w, new FakeCiGitHub());
    try {
      expect((await del.inject({ method: 'DELETE', url: `/agents/${agentId}` })).statusCode).toBeLessThan(300);
    } finally {
      await del.close();
    }
    expect(await w.db.select().from(t.ciRuns)).toHaveLength(1);
    expect(await w.db.select().from(t.agentRuns).where(eq(t.agentRuns.source, 'ci'))).toHaveLength(1);
    const after = (await runs()).json[0];
    expect(after.id).toBe(before.id);
    expect(after.agent_deleted).toBe(true);
    expect(after.agent_name).toBe(before.agent_name);
    expect(after.agent_name).toBeTruthy();
  });

  it('AC-112: deleting the installation keeps the runs', async () => {
    await syncUntilIdle(w, new FakeCiGitHub(ghFor([A()])));
    await w.db.delete(t.ciInstallations);
    expect(await w.db.select().from(t.ciRuns)).toHaveLength(1);
    expect((await runs()).json).toHaveLength(1);
  });
});
