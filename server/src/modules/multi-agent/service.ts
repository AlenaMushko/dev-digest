import type { AgentRunEstimates, MultiAgentRun, MultiAgentRunSummary } from '@devdigest/shared';
import type { MultiAgentDeps } from './ports.js';

/** Multi-agent run use cases. NOT_IMPLEMENTED (T10-T12). */
export class MultiAgentRunService {
  constructor(private deps: MultiAgentDeps) {}

  launch(
    _workspaceId: string,
    _prId: string,
    _body: unknown,
    _idempotencyKey: string | undefined,
    _logger?: unknown,
  ): Promise<MultiAgentRun> {
    throw new Error('NOT_IMPLEMENTED');
  }
  get(_workspaceId: string, _id: string): Promise<MultiAgentRun> {
    throw new Error('NOT_IMPLEMENTED');
  }
  listForPull(_workspaceId: string, _prId: string): Promise<MultiAgentRunSummary[]> {
    throw new Error('NOT_IMPLEMENTED');
  }
  estimates(_workspaceId: string): Promise<AgentRunEstimates> {
    throw new Error('NOT_IMPLEMENTED');
  }
  finalize(_id: string): Promise<void> {
    throw new Error('NOT_IMPLEMENTED');
  }
  recoverOnBoot(): Promise<number> {
    throw new Error('NOT_IMPLEMENTED');
  }
}
