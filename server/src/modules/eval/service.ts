import type {
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseSaved,
  EvalRunStartResponse,
} from '@devdigest/shared';
import type {
  EvalAgentReader,
  EvalCaseStore,
  EvalFindingReader,
  EvalRunStore,
  RunExecutor,
} from './ports.js';

/** Case, draft and run-start use cases (AC-3, AC-9 … AC-19). Stub: implemented in T5–T8. */

export interface EvalServiceDeps {
  cases: EvalCaseStore;
  runs: EvalRunStore;
  agents: EvalAgentReader;
  findings: EvalFindingReader;
  /** Started with `void` after the 202; never awaited by `startRun`. */
  executor: RunExecutor;
  clock: () => Date;
}

export class EvalService {
  constructor(protected readonly deps: EvalServiceDeps) {}

  async createCase(_ws: string, _agentId: string, _input: EvalCaseInput): Promise<EvalCaseSaved> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async updateCase(_ws: string, _caseId: string, _input: EvalCaseInput): Promise<EvalCaseSaved> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async deleteCase(_ws: string, _caseId: string): Promise<void> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async listCases(_ws: string, _agentId: string): Promise<EvalCase[]> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async draftFromFinding(_ws: string, _findingId: string): Promise<EvalCaseDraft> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async startRun(
    _ws: string,
    _agentId: string,
    _body: { case_id?: string },
  ): Promise<EvalRunStartResponse> {
    throw new Error('NOT_IMPLEMENTED');
  }
  async reapInterrupted(): Promise<number> {
    throw new Error('NOT_IMPLEMENTED');
  }
}
