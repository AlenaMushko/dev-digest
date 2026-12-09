import type { EdgeRow, FileFactsRow } from '../../repo-intel/types.js';
import type { Facts, ManifestFile, ScoredFile } from '../types.js';

/** Deterministic facts object from manifests and the facade snapshot (AC-2). Stub, implemented in T6. */
export function buildFacts(_input: {
  manifests: ManifestFile[];
  ranked: ScoredFile[];
  edges: EdgeRow[];
  endpointFacts: FileFactsRow[];
  topDirs: string[];
}): Facts {
  throw new Error('NOT_IMPLEMENTED');
}

/** Variable NAMES of an `.env.example` (AC-3); values are discarded. Stub, T6. */
export function parseEnvNames(_text: string): string[] {
  throw new Error('NOT_IMPLEMENTED');
}

/** Values of a fact id, `undefined` when the id does not exist. Stub, T6. */
export function factValues(_facts: Facts, _id: string): string[] | undefined {
  throw new Error('NOT_IMPLEMENTED');
}
