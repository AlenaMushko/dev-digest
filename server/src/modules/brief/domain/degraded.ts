import type { BriefFocusItem, BriefRisk } from '@devdigest/shared';
import type { BriefFacts, GroundingContext, RedactionCounts } from '../types.js';

export function buildDegradedContent(
  _facts: BriefFacts,
  _ctx: GroundingContext,
): { risks: BriefRisk[]; review_focus: BriefFocusItem[]; redactionsOutput: RedactionCounts } {
  throw new Error('NOT_IMPLEMENTED');
}
