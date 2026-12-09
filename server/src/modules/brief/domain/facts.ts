import type { BlastRadius, BriefSource, SmartDiffRole } from '@devdigest/shared';
import type {
  BriefFacts,
  BriefFileRow,
  BriefPrRow,
  FindingRow,
  RedactionCounts,
  StoredIntentView,
} from '../types.js';

export function isExcludedPath(_path: string): boolean {
  throw new Error('NOT_IMPLEMENTED');
}

export function buildFacts(_input: {
  pr: BriefPrRow;
  files: BriefFileRow[];
  roles: Map<string, SmartDiffRole>;
  tooBig: boolean;
  intent: StoredIntentView | null;
  blast: BlastRadius;
  findings: FindingRow[] | null;
  reviewForHead: boolean;
  docPaths: string[] | null;
}): {
  facts: BriefFacts;
  sources: BriefSource[];
  filesWithoutPatch: number;
  droppedPaths: number;
  redactionsInput: RedactionCounts;
} {
  throw new Error('NOT_IMPLEMENTED');
}
