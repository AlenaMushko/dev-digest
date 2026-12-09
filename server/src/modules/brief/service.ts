import type { BriefGenerateAccepted, PrBriefState } from '@devdigest/shared';
import type { BlastReader, BriefStore, JobQueue, ModelResolver, Sha256 } from './ports.js';

export interface BriefServiceDeps {
  store: Pick<
    BriefStore,
    | 'getPr'
    | 'getPrFiles'
    | 'getStoredIntent'
    | 'getFindingsForHead'
    | 'readRow'
    | 'claim'
    | 'failQueued'
    | 'reapInterrupted'
  >;
  jobs: JobQueue;
  blast: BlastReader;
  model: ModelResolver;
  sha256: Sha256;
}

/** Stub (T14 fills it in): the constructor stores deps and does no I/O. */
export class BriefService {
  constructor(private readonly d: BriefServiceDeps) {}

  async getState(_workspaceId: string, _prId: string): Promise<PrBriefState> {
    void this.d;
    throw new Error('NOT_IMPLEMENTED');
  }

  async requestGeneration(_workspaceId: string, _prId: string): Promise<BriefGenerateAccepted> {
    throw new Error('NOT_IMPLEMENTED');
  }

  async reapInterrupted(): Promise<number> {
    throw new Error('NOT_IMPLEMENTED');
  }
}
