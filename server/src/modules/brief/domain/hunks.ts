import type { HunkFact } from '../types.js';

export function parseHunkRanges(
  _patch: string | null,
  _fileIndex: number,
): { hunks: HunkFact[]; valid: boolean } {
  throw new Error('NOT_IMPLEMENTED');
}
