import { COMPOSE_FILES, MANIFEST_ALLOWLIST, MAX_FILES_READ } from './constants.js';
import { parseComposeServices } from './domain/compose.js';
import { redactText } from './domain/redact.js';
import type { ManifestReader } from './ports.js';
import type { ManifestFile } from './types.js';

type SkipReason = 'not_found' | 'too_large' | 'unreadable';

/** A workspace dir chosen by the caller is only ever a plain relative path of safe segments. */
const SAFE_DIR_RE = /^[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)*$/;

function isSafeDir(dir: string): boolean {
  if (dir.length > 200 || !SAFE_DIR_RE.test(dir)) return false;
  return dir.split('/').every((seg) => seg !== '.' && seg !== '..');
}

/**
 * Reads the AC-1 allowlist (plus `<dir>/package.json` for the dirs `chooseDirs`
 * picks from the root manifests) through the `ManifestReader` port only; never
 * walks directories and never asks for another `.env*` file. At most 40
 * successful reads (AC-4); a refused read is recorded with its reason.
 */
export async function collectManifests(
  reader: ManifestReader,
  cloneRoot: string,
  chooseDirs: (root: ManifestFile[]) => string[],
): Promise<{
  read: ManifestFile[];
  skipped: { path: string; reason: SkipReason }[];
}> {
  const read: ManifestFile[] = [];
  const skipped: { path: string; reason: SkipReason }[] = [];

  const attempt = async (rel: string): Promise<void> => {
    if (read.length >= MAX_FILES_READ) return;
    const res = await reader.read(cloneRoot, rel);
    if (res.ok) read.push({ path: rel, text: res.text });
    else skipped.push({ path: rel, reason: res.reason });
  };

  for (const rel of MANIFEST_ALLOWLIST) await attempt(rel);

  const seen = new Set<string>();
  for (const dir of chooseDirs([...read])) {
    if (read.length >= MAX_FILES_READ) break;
    if (!isSafeDir(dir) || seen.has(dir)) continue;
    seen.add(dir);
    await attempt(`${dir}/package.json`);
  }
  return { read, skipped };
}

const EXTRA_CONTEXTS = 4;
const EXTRA_TOP_DIRS = 4;

function normaliseContext(raw: string): string | null {
  let d = raw.trim().replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (d === '' || d === '.') return null;
  return isSafeDir(d) ? d : null;
}

/** Extra `<dir>/package.json` dirs: <= 4 compose build contexts, then <= 4 top dirs. */
export function extraManifestDirs(
  root: ManifestFile[],
  topDirs: string[],
  chosen: string[],
): string[] {
  const contexts = new Set<string>();
  for (const m of root) {
    if (!(COMPOSE_FILES as readonly string[]).includes(m.path)) continue;
    for (const svc of parseComposeServices(redactText(m.text).text)) {
      const d = svc.build === null ? null : normaliseContext(svc.build);
      if (d !== null) contexts.add(d);
    }
  }
  const ctx = [...contexts].sort().slice(0, EXTRA_CONTEXTS);
  const taken = new Set<string>([...chosen, ...ctx]);
  const tops: string[] = [];
  for (const d of topDirs) {
    if (tops.length >= EXTRA_TOP_DIRS) break;
    if (taken.has(d) || !isSafeDir(d)) continue;
    taken.add(d);
    tops.push(d);
  }
  return [...ctx, ...tops];
}
