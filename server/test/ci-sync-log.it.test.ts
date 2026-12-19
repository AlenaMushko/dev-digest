/** NFR-10: a sync logs per-installation counts and codes only — no artifact bodies, no secrets. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as t from '../src/db/schema.js';
import { describeDocker, startCiWorld, seedAgent, seedInstallation, seedRepo, MapSecrets, type CiWorld } from './helpers/ci-it.js';
import { ghFor } from './helpers/ci-sync.js';
import { FakeCiGitHub, SENTINEL_GH_TOKEN } from './helpers/ci.js';
import { startSync, getSyncStatus } from '../src/modules/ci/service/sync.js';

describeDocker('ci sync observability (NFR-10)', () => {
  let w: CiWorld;
  beforeAll(async () => {
    w = await startCiWorld();
    await seedRepo(w);
  });
  afterAll(async () => w?.pg.stop());

  it('NFR-10: logs ingested / skipped / errored counts per installation and nothing sensitive', async () => {
    const a = await seedAgent(w);
    const inst = await seedInstallation(w, a.id, { status: 'active', configFingerprint: 'c'.repeat(64), activatedAt: new Date('2026-12-10T00:00:00Z') });
    const lines: { line: string; fields?: Record<string, unknown> }[] = [];
    const gh = new FakeCiGitHub(ghFor([{ runId: 1, attempt: 1 }]));
    const deps = { db: w.db, github: async () => gh, secrets: new MapSecrets({ GITHUB_TOKEN: SENTINEL_GH_TOKEN }), log: (line: string, fields?: Record<string, unknown>) => void lines.push({ line, fields }) };
    await startSync(deps, w.workspaceId);
    for (let i = 0; i < 100 && (await getSyncStatus(deps, w.workspaceId)).status === 'in_progress'; i++) await new Promise((r) => setTimeout(r, 50));
    const rec = lines.find((l) => l.line === 'ci.sync.installation');
    expect(rec?.fields).toMatchObject({ installation: inst.id, ingested: 1, skipped: 0, errored: 0 });
    const text = JSON.stringify(lines);
    expect(text).not.toContain(SENTINEL_GH_TOKEN);
    expect(text).not.toContain('devdigest-result.json');
    expect(await w.db.select().from(t.ciRuns)).toHaveLength(1);
  });
});
