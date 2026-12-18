import type { Db } from '../../db/client.js';
import type { MultiAgentRunStatus } from '@devdigest/shared';
import type { MultiAgentRunStore, StoredMultiRun } from './ports.js';

/** Drizzle-backed MultiAgentRunStore. NOT_IMPLEMENTED (T9). */
export class MultiAgentRepository implements MultiAgentRunStore {
  constructor(_db: Db) {}

  findByIdempotencyKey(_workspaceId: string, _key: string): Promise<StoredMultiRun | null> {
    throw new Error('NOT_IMPLEMENTED');
  }
  findRunningForPull(_workspaceId: string, _prId: string): Promise<StoredMultiRun | null> {
    throw new Error('NOT_IMPLEMENTED');
  }
  createWithChildren(_input: {
    workspaceId: string;
    prId: string;
    agents: { id: string; provider: string; model: string }[];
    concurrencyLimit: number;
    idempotencyKey: string | null;
    requestHash: string;
  }): Promise<{ multiRun: StoredMultiRun; runIds: string[] }> {
    throw new Error('NOT_IMPLEMENTED');
  }
  getById(_workspaceId: string, _id: string): Promise<StoredMultiRun | null> {
    throw new Error('NOT_IMPLEMENTED');
  }
  listForPull(_workspaceId: string, _prId: string): Promise<StoredMultiRun[]> {
    throw new Error('NOT_IMPLEMENTED');
  }
  finalize(_id: string, _status: MultiAgentRunStatus, _completedAt: Date): Promise<boolean> {
    throw new Error('NOT_IMPLEMENTED');
  }
  listRunning(): Promise<StoredMultiRun[]> {
    throw new Error('NOT_IMPLEMENTED');
  }
  markRecovered(_id: string, _status: MultiAgentRunStatus, _recoveredAt: Date): Promise<boolean> {
    throw new Error('NOT_IMPLEMENTED');
  }
}
