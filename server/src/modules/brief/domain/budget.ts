import type { ChatMessage } from '@devdigest/shared';
import type { BriefFacts, ShedCounts } from '../types.js';

export function fitToBudget(_input: {
  facts: BriefFacts;
  schemaJson: string;
  count: (text: string) => number;
}):
  | { ok: true; facts: BriefFacts; messages: ChatMessage[]; estimated: number; shed: ShedCounts }
  | { ok: false; estimated: number; shed: ShedCounts } {
  throw new Error('NOT_IMPLEMENTED');
}
