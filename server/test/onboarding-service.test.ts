import { describe, it, expect, vi } from 'vitest';
import { OnboardingService, type OnboardingServiceDeps } from '../src/modules/onboarding/service.js';
import type { OnboardingRow } from '../src/modules/onboarding/types.js';

const repo = { id: 'r1', workspaceId: 'w1', owner: 'a', name: 'b', fullName: 'a/b', clonePath: '/clone' };

function row(over: Partial<OnboardingRow>): OnboardingRow {
  const now = new Date();
  return {
    repoId: 'r1', json: null, generatedAt: null, tourIndexSha: null, tourHeadSha: null, tourModel: null,
    tourTokensIn: null, tourTokensOut: null, tourCoverage: null, status: 'failed', generationId: 'g0',
    requestedAt: new Date(now.getTime() - 10_000), startedAt: null, finishedAt: new Date(now.getTime() - 5_000),
    error: 'llm_error', attemptModel: null, attemptTokensIn: null, attemptTokensOut: null, attemptCoverage: null,
    dbNow: now, ...over,
  };
}

function make(over: Partial<OnboardingServiceDeps['store']> = {}, enqueue = vi.fn(async () => ({}))) {
  const store = {
    getRepo: vi.fn(async (ws: string, id: string) => (ws === 'w1' && id === 'r1' ? repo : undefined)),
    readRow: vi.fn(async () => undefined as OnboardingRow | undefined),
    claim: vi.fn(async () => ({ generationId: 'g1', status: 'queued' as const })),
    failQueued: vi.fn(async () => true),
    reapInterrupted: vi.fn(async () => 2),
    ...over,
  };
  const service = new OnboardingService({
    store,
    intel: { getIndexState: vi.fn() } as never,
    jobs: { enqueue },
  });
  return { service, store, enqueue };
}

describe('OnboardingService', () => {
  it('404 for foreign or unknown repo, on GET and POST, writing nothing', async () => {
    const { service, store, enqueue } = make();
    await expect(service.getState('w2', 'r1')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.requestGeneration('w1', 'nope')).rejects.toMatchObject({ statusCode: 404 });
    expect(store.claim).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('GET with no row returns both objects null', async () => {
    const { service } = make();
    expect(await service.getState('w1', 'r1')).toEqual({
      tour: null, latest_generation: null, stale: false, cooldown_retry_after_seconds: null,
    });
  });

  it('422 repo_not_cloned writes nothing', async () => {
    const { service, store } = make({ getRepo: vi.fn(async () => ({ ...repo, clonePath: null })) });
    await expect(service.requestGeneration('w1', 'r1')).rejects.toMatchObject({ code: 'repo_not_cloned', statusCode: 422 });
    expect(store.claim).not.toHaveBeenCalled();
  });

  it('claims and enqueues one job', async () => {
    const { service, enqueue } = make();
    expect(await service.requestGeneration('w1', 'r1')).toEqual({ generation_id: 'g1', status: 'queued' });
    expect(enqueue).toHaveBeenCalledWith('w1', 'onboarding-generate', { repoId: 'r1', generationId: 'g1' });
  });

  it('503 and failQueued when enqueue throws', async () => {
    const { service, store } = make({}, vi.fn(async () => { throw new Error('x'); }));
    await expect(service.requestGeneration('w1', 'r1')).rejects.toMatchObject({
      code: 'onboarding_enqueue_failed', statusCode: 503,
    });
    expect(store.failQueued).toHaveBeenCalledWith('r1', 'g1', 'enqueue_failed');
  });

  it('returns the active generation when the claim is refused by a live lease', async () => {
    const { service, enqueue } = make({
      claim: vi.fn(async () => null),
      readRow: vi.fn(async () => row({ status: 'running', generationId: 'gA', error: null, startedAt: new Date(), finishedAt: null })),
    });
    expect(await service.requestGeneration('w1', 'r1')).toEqual({ generation_id: 'gA', status: 'running' });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('429 with retry_after_seconds inside the cooldown', async () => {
    const { service } = make({ claim: vi.fn(async () => null), readRow: vi.fn(async () => row({})) });
    await expect(service.requestGeneration('w1', 'r1')).rejects.toMatchObject({
      code: 'onboarding_cooldown', statusCode: 429, details: { retry_after_seconds: expect.any(Number) },
    });
  });

  it('reapInterrupted delegates to the store', async () => {
    expect(await make().service.reapInterrupted()).toBe(2);
  });
});
