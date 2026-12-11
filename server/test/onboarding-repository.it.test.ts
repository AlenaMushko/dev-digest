import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import * as t from '../src/db/schema.js';
import { OnboardingRepository } from '../src/modules/onboarding/repository.js';
import type { FinishInput } from '../src/modules/onboarding/types.js';

/** OnboardingRepository over real Postgres: claim / lease / CAS / D5 tour rule / reaper. */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const COVERAGE = { llm: 'ok' } as never;
const tourJson = (tag: string) => ({ tag }) as never;
const finishInput = (over: Partial<FinishInput> & { tag?: string } = {}): FinishInput => ({
  status: 'succeeded',
  error: null,
  model: 'm-new',
  tokensIn: 10,
  tokensOut: 20,
  coverage: COVERAGE,
  llmOk: true,
  tour: { json: tourJson(over.tag ?? 'new'), indexSha: 'idx-new', headSha: 'head-new' },
  ...over,
});

d('OnboardingRepository (it)', () => {
  let pg: PgFixture;
  let repo: OnboardingRepository;
  let repoId: string;

  beforeAll(async () => {
    pg = await startPg();
    repo = new OnboardingRepository(pg.handle.db);
  });
  afterAll(async () => {
    await pg?.stop();
  });
  beforeEach(async () => {
    const db = pg.handle.db;
    await db.delete(t.workspaces);
    const [ws] = await db.insert(t.workspaces).values({ name: 'w' }).returning();
    const [r] = await db
      .insert(t.repos)
      .values({ workspaceId: ws!.id, owner: 'o', name: 'n', fullName: 'o/n', clonePath: '/x' })
      .returning();
    repoId = r!.id;
  });

  const setRow = (v: Record<string, unknown>) =>
    pg.handle.db.update(t.onboarding).set(v).where(eq(t.onboarding.repoId, repoId));
  const ago = (s: number) => sql`now() - (${s} * interval '1 second')`;

  it('getRepo is workspace scoped', async () => {
    const r = await repo.getRepoForJob(repoId);
    expect(r?.fullName).toBe('o/n');
    expect(await repo.getRepo(r!.workspaceId, repoId)).toBeDefined();
    expect(await repo.getRepo('00000000-0000-4000-8000-000000000000', repoId)).toBeUndefined();
  });

  it('two concurrent claims on a fresh repo yield exactly one row', async () => {
    const results = await Promise.all([repo.claim(repoId), repo.claim(repoId)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const row = await repo.readRow(repoId);
    expect(row?.status).toBe('queued');
    expect(row?.generationId).toBe(results.find(Boolean)!.generationId);
    expect(row?.dbNow).toBeInstanceOf(Date);
  });

  it('a second claim inside an active lease or cooldown claims nothing', async () => {
    expect(await repo.claim(repoId)).not.toBeNull();
    expect(await repo.claim(repoId)).toBeNull();
  });

  it('queued lease: 299 s is active, 301 s is taken over', async () => {
    const first = await repo.claim(repoId);
    await setRow({ requestedAt: ago(299) });
    expect(await repo.claim(repoId)).toBeNull();
    await setRow({ requestedAt: ago(301) });
    const next = await repo.claim(repoId);
    expect(next).not.toBeNull();
    expect(next!.generationId).not.toBe(first!.generationId);
  });

  it('running lease: 149 s is active, 151 s is taken over', async () => {
    await repo.claim(repoId);
    const gen = (await repo.readRow(repoId))!.generationId!;
    await repo.markRunning(repoId, gen);
    await setRow({ requestedAt: ago(200), startedAt: ago(149) });
    expect(await repo.claim(repoId)).toBeNull();
    await setRow({ startedAt: ago(151) });
    expect(await repo.claim(repoId)).not.toBeNull();
  });

  it('terminal row: cooldown 59 s blocks, 61 s allows; interrupted / enqueue_failed skip it', async () => {
    const c = (await repo.claim(repoId))!;
    await repo.markRunning(repoId, c.generationId);
    await repo.finish(repoId, c.generationId, finishInput({ status: 'failed', error: 'llm_error', tour: null }));
    await setRow({ requestedAt: ago(59) });
    expect(await repo.claim(repoId)).toBeNull();
    await setRow({ requestedAt: ago(61) });
    const c2 = (await repo.claim(repoId))!;
    expect(c2).not.toBeNull();
    // fresh failure with enqueue_failed is claimable at once
    expect(await repo.failQueued(repoId, c2.generationId, 'enqueue_failed')).toBe(true);
    const c3 = await repo.claim(repoId);
    expect(c3).not.toBeNull();
    // fresh interrupted failure too
    await repo.reapInterrupted();
    expect((await repo.readRow(repoId))?.error).toBe('interrupted');
    expect(await repo.claim(repoId)).not.toBeNull();
  });

  it('CAS: wrong generation or wrong status affects 0 rows', async () => {
    const c = (await repo.claim(repoId))!;
    const other = '11111111-1111-4111-8111-111111111111';
    expect(await repo.markRunning(repoId, other)).toBe(false);
    expect(await repo.finish(repoId, c.generationId, finishInput())).toBe(false); // still queued
    expect(await repo.markRunning(repoId, c.generationId)).toBe(true);
    expect(await repo.markRunning(repoId, c.generationId)).toBe(false);
    expect(await repo.failQueued(repoId, c.generationId, 'enqueue_failed')).toBe(false); // running
    expect(await repo.finish(repoId, other, finishInput())).toBe(false);
    expect(await repo.finish(repoId, c.generationId, finishInput())).toBe(true);
    expect(await repo.finish(repoId, c.generationId, finishInput())).toBe(false); // late answer
  });

  it('tour group: first write, kept after a failed regeneration, replaced when llm ok', async () => {
    const run = async (input: FinishInput) => {
      await setRow({ requestedAt: ago(120) });
      const c = (await repo.claim(repoId))!;
      await repo.markRunning(repoId, c.generationId);
      expect(await repo.finish(repoId, c.generationId, input)).toBe(true);
      return (await repo.readRow(repoId))!;
    };
    // (b) no tour yet: written even with llmOk false (skeleton)
    await pg.handle.db.insert(t.onboarding).values({ repoId, requestedAt: sql`now() - interval '1 hour'` });
    let row = await run(finishInput({ llmOk: false, tag: 'skeleton', coverage: { llm: 'failed' } as never }));
    expect(row.json).toEqual({ tag: 'skeleton' });
    expect(row.generatedAt).toBeInstanceOf(Date);
    // (c) stored tour has llm=failed: replaced even by another failure
    row = await run(finishInput({ llmOk: false, tag: 'skeleton2', coverage: { llm: 'failed' } as never }));
    expect(row.json).toEqual({ tag: 'skeleton2' });
    // llm ok: replaced
    row = await run(finishInput({ llmOk: true, tag: 'good', model: 'm-good' }));
    expect(row.json).toEqual({ tag: 'good' });
    expect(row.tourModel).toBe('m-good');
    const goodAt = row.generatedAt;
    // failed regeneration over a good tour: tour group untouched, attempt group written
    row = await run(
      finishInput({ llmOk: false, status: 'failed', error: 'llm_error', tag: 'bad', model: 'm-bad', coverage: { llm: 'failed' } as never }),
    );
    expect(row.json).toEqual({ tag: 'good' });
    expect(row.tourModel).toBe('m-good');
    expect(row.tourIndexSha).toBe('idx-new');
    expect(row.tourCoverage).toEqual(COVERAGE);
    expect(row.generatedAt).toEqual(goodAt);
    expect(row.status).toBe('failed');
    expect(row.error).toBe('llm_error');
    expect(row.attemptModel).toBe('m-bad');
    // claim never touches the tour group
    await setRow({ requestedAt: ago(120) });
    await repo.claim(repoId);
    row = (await repo.readRow(repoId))!;
    expect(row.json).toEqual({ tag: 'good' });
    expect(row.attemptModel).toBeNull();
  });

  it('tour = null (no_facts) writes the attempt group and leaves the tour group', async () => {
    await pg.handle.db.insert(t.onboarding).values({ repoId, json: { tag: 'old' }, requestedAt: sql`now() - interval '1 hour'` });
    const c = (await repo.claim(repoId))!;
    await repo.markRunning(repoId, c.generationId);
    await repo.finish(repoId, c.generationId, finishInput({ status: 'failed', error: 'no_facts', tour: null }));
    const row = (await repo.readRow(repoId))!;
    expect(row.json).toEqual({ tag: 'old' });
    expect(row.error).toBe('no_facts');
  });

  it('reapInterrupted fails queued and running rows only', async () => {
    const c = (await repo.claim(repoId))!;
    expect(await repo.reapInterrupted()).toBe(1);
    const row = (await repo.readRow(repoId))!;
    expect(row.status).toBe('failed');
    expect(row.error).toBe('interrupted');
    expect(row.finishedAt).toBeInstanceOf(Date);
    expect(row.generationId).toBe(c.generationId);
    expect(await repo.reapInterrupted()).toBe(0);
  });
});
