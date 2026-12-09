import type { BriefFileRef } from '@devdigest/shared';
import type { BriefLlmOutput } from '../llm-schema.js';
import type { GroundedBrief, GroundingContext } from '../types.js';

export function resolveEvidenceRef(_id: string, _ctx: GroundingContext): BriefFileRef | null {
  throw new Error('NOT_IMPLEMENTED');
}

export function groundOutput(_output: BriefLlmOutput, _ctx: GroundingContext): GroundedBrief {
  throw new Error('NOT_IMPLEMENTED');
}
