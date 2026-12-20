import type { Container } from '../../platform/container.js';
import { ReviewService } from '../reviews/service.js';
import { MultiAgentRepository } from './repository.js';
import { MultiAgentRunService } from './service.js';

/**
 * Module composition root (used by routes and `app.ts`): the Drizzle store, the
 * reviews service as the `LinkedReviewRuns` port, the agents repository as the
 * agent directory, and the configured limits.
 */
export function createMultiAgentRunService(container: Container): MultiAgentRunService {
  return new MultiAgentRunService({
    store: new MultiAgentRepository(container.db),
    reviews: new ReviewService(container),
    agents: container.agentsRepo,
    limits: {
      perRun: container.config.multiAgentConcurrency,
      global: container.config.multiAgentGlobalConcurrency,
    },
    now: () => new Date(),
  });
}
