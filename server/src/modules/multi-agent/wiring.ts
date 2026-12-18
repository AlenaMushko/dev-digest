import type { Container } from '../../platform/container.js';
import { MultiAgentRunService } from './service.js';
import type { MultiAgentDeps } from './ports.js';

/**
 * Composition root of the module. Stub (T1): real wiring of store, reviews,
 * agents and limits lands in T13.
 */
export function createMultiAgentRunService(_container: Container): MultiAgentRunService {
  const deps = {} as MultiAgentDeps;
  return new MultiAgentRunService(deps);
}
