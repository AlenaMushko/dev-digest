import type { OnboardingGenerateAccepted, OnboardingState, OnboardingTourRecord } from '@devdigest/shared';
import { OnboardingCoverage } from '@devdigest/shared';
import type { Container } from '../../platform/container.js';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { ONBOARDING_JOB_KIND } from './constants.js';
import { cooldownRemainingSeconds, deriveLatestGeneration, isLeaseActive, isStale, parseStoredTour } from './domain/lifecycle.js';
import type { JobQueue, OnboardingStore, RepoIntelReader } from './ports.js';
import { OnboardingRepository } from './repository.js';
import type { OnboardingRow } from './types.js';

export interface OnboardingServiceDeps {
  store: Pick<OnboardingStore, 'getRepo' | 'readRow' | 'claim' | 'failQueued' | 'reapInterrupted'>;
  intel: Pick<RepoIntelReader, 'getIndexState'>;
  jobs: JobQueue;
}

/** The stored tour group as the API shows it; `null` when absent or corrupt (AC-36). */
function tourRecordOf(row: OnboardingRow): OnboardingTourRecord | null {
  const json = parseStoredTour(row.json);
  const coverage = OnboardingCoverage.safeParse(row.tourCoverage);
  if (!json || !coverage.success || !row.generatedAt) return null;
  return {
    json,
    generated_at: row.generatedAt.toISOString(),
    index_sha: row.tourIndexSha,
    head_sha: row.tourHeadSha,
    // A skeleton tour (no model call) stores null; the contract wants a string / integers.
    model: row.tourModel ?? '',
    tokens_in: row.tourTokensIn ?? 0,
    tokens_out: row.tourTokensOut ?? 0,
    coverage: coverage.data,
  };
}

/** Onboarding state read, generation claim + enqueue, boot reaper (AC-26..AC-31, AC-49, AC-56, AC-57). */
export class OnboardingService {
  constructor(private readonly d: OnboardingServiceDeps) {}

  /** Ownership first: an unknown or foreign repo is a 404 and nothing else runs (AC-49). */
  private async ownedRepo(workspaceId: string, repoId: string) {
    const repo = await this.d.store.getRepo(workspaceId, repoId);
    if (!repo) throw new NotFoundError('Repo not found');
    return repo;
  }

  async getState(workspaceId: string, repoId: string): Promise<OnboardingState> {
    await this.ownedRepo(workspaceId, repoId);
    const row = await this.d.store.readRow(repoId);
    if (!row) return { tour: null, latest_generation: null, stale: false, cooldown_retry_after_seconds: null };
    const tour = tourRecordOf(row);
    let stale = false;
    if (tour) {
      const { lastIndexedSha } = await this.d.intel.getIndexState(repoId);
      stale = isStale(tour, lastIndexedSha);
    }
    return {
      tour,
      latest_generation: deriveLatestGeneration(row),
      stale,
      cooldown_retry_after_seconds: cooldownRemainingSeconds(row),
    };
  }

  async requestGeneration(workspaceId: string, repoId: string): Promise<OnboardingGenerateAccepted> {
    const repo = await this.ownedRepo(workspaceId, repoId);
    if (!repo.clonePath) {
      throw new AppError('repo_not_cloned', 'Repository is not cloned yet', 422);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const claimed = await this.d.store.claim(repoId);
      if (claimed) {
        try {
          await this.d.jobs.enqueue(workspaceId, ONBOARDING_JOB_KIND, {
            repoId,
            generationId: claimed.generationId,
          });
        } catch {
          await this.d.store.failQueued(repoId, claimed.generationId, 'enqueue_failed');
          throw new AppError('onboarding_enqueue_failed', 'Could not queue the generation', 503);
        }
        return { generation_id: claimed.generationId, status: 'queued' };
      }
      // Not claimed: an active lease is returned as is (single flight), else the cooldown applies.
      const row = await this.d.store.readRow(repoId);
      if (row?.generationId && row.status && isLeaseActive(row)) {
        return { generation_id: row.generationId, status: row.status };
      }
      const retry = row ? cooldownRemainingSeconds(row) : null;
      if (retry !== null) {
        throw new AppError('onboarding_cooldown', 'Generation requested too soon', 429, {
          retry_after_seconds: retry,
        });
      }
      // The row changed between claim and read (lease just expired): claim once more.
    }
    throw new AppError('onboarding_cooldown', 'Generation requested too soon', 429, { retry_after_seconds: 1 });
  }

  /** Boot reaper (AC-56): expired queued/running rows become failed/interrupted. */
  reapInterrupted(): Promise<number> {
    return this.d.store.reapInterrupted();
  }
}

/** Factory used by `app.ts` (boot reaper) so it never imports the repository (onion). */
export function createOnboardingService(container: Container): OnboardingService {
  return new OnboardingService({
    store: new OnboardingRepository(container.db),
    intel: container.repoIntel,
    jobs: container.jobs,
  });
}
