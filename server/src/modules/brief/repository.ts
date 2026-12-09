import type { DbExecutor } from '../../db/client.js';
import type { BriefStore } from './ports.js';
import type {
  BriefFileRow,
  BriefPrRow,
  BriefRow,
  FinishInput,
  FindingRow,
  FindingStatusRow,
  StoredIntentView,
} from './types.js';

const notImplemented = (): never => {
  throw new Error('NOT_IMPLEMENTED');
};

/** Stub (T12 fills it in): the constructor only stores the executor. */
export class BriefRepository implements BriefStore {
  constructor(private readonly db: DbExecutor) {}

  getPr(_workspaceId: string, _prId: string): Promise<BriefPrRow | undefined> {
    return notImplemented();
  }
  getPrForJob(_prId: string): Promise<BriefPrRow | undefined> {
    return notImplemented();
  }
  getPrFiles(_prId: string): Promise<BriefFileRow[]> {
    return notImplemented();
  }
  getStoredIntent(_prId: string): Promise<StoredIntentView | null> {
    return notImplemented();
  }
  getFindingsForHead(
    _workspaceId: string,
    _prId: string,
    _filesHeadSha: string | null,
  ): Promise<{ reviewForHead: boolean; open: FindingRow[]; statuses: FindingStatusRow[] }> {
    return notImplemented();
  }
  readRow(_prId: string): Promise<BriefRow | undefined> {
    return notImplemented();
  }
  claim(_prId: string): Promise<{ generationId: string } | null> {
    return notImplemented();
  }
  markRunning(_prId: string, _generationId: string): Promise<boolean> {
    return notImplemented();
  }
  checkOwnership(
    _prId: string,
    _generationId: string,
  ): Promise<{ owned: boolean; headSha: string | null; filesHeadSha: string | null }> {
    return notImplemented();
  }
  readHeadSha(_prId: string): Promise<string | null> {
    return notImplemented();
  }
  finish(_prId: string, _generationId: string, _input: FinishInput): Promise<boolean> {
    return notImplemented();
  }
  failQueued(_prId: string, _generationId: string): Promise<boolean> {
    return notImplemented();
  }
  reapInterrupted(): Promise<number> {
    return notImplemented();
  }
}
