import type { BlastReader, BriefStore, Clock, CostEstimator, DocPathLister, ModelResolver, RunLogger, Sha256, TokenCounter } from './ports.js';

export interface BriefRunnerDeps {
  store: BriefStore;
  blast: BlastReader;
  docs: DocPathLister;
  model: ModelResolver;
  tokens: TokenCounter;
  cost: CostEstimator;
  log: RunLogger;
  clock: Clock;
  sha256: Sha256;
}

/** Stub (T13 fills it in): the constructor stores deps and does no I/O. */
export class BriefGenerationRunner {
  constructor(private readonly d: BriefRunnerDeps) {}

  /** Never throws once implemented. */
  async run(_payload: { prId: string; generationId: string }): Promise<void> {
    void this.d;
    throw new Error('NOT_IMPLEMENTED');
  }
}
