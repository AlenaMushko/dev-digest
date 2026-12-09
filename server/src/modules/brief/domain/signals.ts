import type { BriefFacts, DepFact, SignalFact } from '../types.js';

export function deriveSignals(_input: {
  files: BriefFacts['files'];
  blast: BriefFacts['blast'];
  tooBig: boolean;
}): SignalFact[] {
  throw new Error('NOT_IMPLEMENTED');
}

export function parseDependencyFacts(
  _path: string,
  _patch: string | null,
  _fileIndex: number,
): DepFact[] {
  throw new Error('NOT_IMPLEMENTED');
}
