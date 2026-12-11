import type { Container } from '../../platform/container.js';
import { OnboardingRepository } from './repository.js';
import { OnboardingService } from './service.js';

/** Module composition root: builds the service with its concrete adapters (used by routes and `app.ts`). */
export function createOnboardingService(container: Container): OnboardingService {
  return new OnboardingService({
    store: new OnboardingRepository(container.db),
    intel: container.repoIntel,
    jobs: container.jobs,
  });
}
