import type { ManifestReader } from './ports.js';
import type { ManifestFile } from './types.js';

/**
 * Reads the AC-1 allowlist (plus `<dir>/package.json` for the dirs `chooseDirs`
 * picks from the root manifests) through the `ManifestReader` port; at most 40
 * reads (AC-4). Stub, implemented in T6.
 */
export async function collectManifests(
  _reader: ManifestReader,
  _cloneRoot: string,
  _chooseDirs: (root: ManifestFile[]) => string[],
): Promise<{
  read: ManifestFile[];
  skipped: { path: string; reason: 'not_found' | 'too_large' | 'unreadable' }[];
}> {
  throw new Error('NOT_IMPLEMENTED');
}
