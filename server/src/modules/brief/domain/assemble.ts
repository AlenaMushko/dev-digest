import type { BriefCoverage, BriefErrorCode, BriefSource, PrRiskBrief } from '@devdigest/shared';
import type { BriefFacts, GroundedBrief, TrimCounts } from '../types.js';

export function assembleBrief(_input: {
  facts: BriefFacts;
  sources: BriefSource[];
  grounded: GroundedBrief | null;
  error: BriefErrorCode | null;
  meta: {
    headSha: string;
    filesHeadSha: string | null;
    generatedAt: string;
    provider: string;
    model: string;
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
  };
  coverage: Omit<BriefCoverage, 'llm' | 'error' | 'trimmed'>;
}): PrRiskBrief {
  throw new Error('NOT_IMPLEMENTED');
}

export function fitStorageLimit(_brief: PrRiskBrief): { brief: PrRiskBrief; trimmed: TrimCounts } | null {
  throw new Error('NOT_IMPLEMENTED');
}
