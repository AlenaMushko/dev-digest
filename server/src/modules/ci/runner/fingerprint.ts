import { createHash } from 'node:crypto';

/**
 * SHA-256 over files sorted by path, each framed as path NUL byte-length NUL bytes
 * (spec R3). Shared by the server and the runner bundle, so it imports only Node built-ins.
 */
export function fingerprintFiles(files: { path: string; bytes: Uint8Array }[]): string {
  const h = createHash('sha256');
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    h.update(f.path, 'utf8');
    h.update('\0');
    h.update(String(f.bytes.byteLength));
    h.update('\0');
    h.update(f.bytes);
  }
  return h.digest('hex');
}
