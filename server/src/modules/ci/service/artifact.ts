import { Unzip, UnzipInflate } from 'fflate';
import { CiResultArtifact } from '@devdigest/shared';
import {
  ARTIFACT_PUSH_CHUNK_BYTES,
  MAX_ARTIFACT_JSON_BYTES,
  MAX_ARTIFACT_ZIP_BYTES,
  RESULT_FILE,
} from '../runner/constants.js';

export type ArtifactRead = { ok: true; json: string } | { ok: false; code: 'artifact_invalid' };
export type ArtifactValidation =
  | { ok: true; artifact: CiResultArtifact }
  | { ok: false; code: 'artifact_invalid' };

const INVALID = { ok: false, code: 'artifact_invalid' } as const;
const EOCD_SIG = 0x06054b50;

/** Entry count declared by the end-of-central-directory record (a bounds check, not a ZIP parser). */
function declaredEntryCount(zip: Uint8Array): number | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const lowest = Math.max(0, zip.length - (22 + 0xffff));
  for (let i = zip.length - 22; i >= lowest; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) return view.getUint16(i + 10, true);
  }
  return null;
}

/**
 * Reads only `devdigest-result.json` from an untrusted zip, in memory (AC-103). Defences, in order:
 * the zip is <= 1 MiB; its declared entry count is exactly 1; the entry is inflated by fflate's
 * STREAMING `Unzip` fed `ARTIFACT_PUSH_CHUNK_BYTES` at a time (output is emitted per push, so
 * every push expands to a bounded amount); a running byte counter aborts the entry as soon as it
 * passes 64 KiB and stops feeding input. Never `unzipSync`, never disk. Peak memory is
 * therefore the 1 MiB zip plus roughly one push worth of output — a design bound this file
 * argues for, not a measured guarantee (the tests prove chunking and early termination).
 */
export function readArtifactZip(bytes: Uint8Array): ArtifactRead {
  if (bytes.length > MAX_ARTIFACT_ZIP_BYTES || bytes.length < 22) return INVALID;
  if (declaredEntryCount(bytes) !== 1) return INVALID;

  const chunks: Uint8Array[] = [];
  let total = 0;
  let entries = 0;
  let failed = false;
  let done = false;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = (file) => {
    entries++;
    if (entries > 1 || file.name !== RESULT_FILE) {
      failed = true;
      file.terminate();
      return;
    }
    file.ondata = (err, chunk, final) => {
      if (err || failed) {
        failed = true;
        return;
      }
      total += chunk.length;
      if (total > MAX_ARTIFACT_JSON_BYTES) {
        failed = true;
        file.terminate();
        return;
      }
      chunks.push(chunk);
      if (final) done = true;
    };
    file.start();
  };

  try {
    for (let at = 0; at < bytes.length && !failed; at += ARTIFACT_PUSH_CHUNK_BYTES) {
      const end = Math.min(at + ARTIFACT_PUSH_CHUNK_BYTES, bytes.length);
      unzip.push(bytes.subarray(at, end), end === bytes.length);
    }
  } catch {
    return INVALID;
  }
  if (failed || !done || entries !== 1) return INVALID;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  try {
    return { ok: true, json: new TextDecoder('utf-8', { fatal: true }).decode(out) };
  } catch {
    return INVALID;
  }
}

/** Size cap + JSON + `CiResultArtifact` (AC-77, AC-79). */
export function validateArtifact(json: string): ArtifactValidation {
  if (new TextEncoder().encode(json).byteLength > MAX_ARTIFACT_JSON_BYTES) return INVALID;
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return INVALID;
  }
  const parsed = CiResultArtifact.safeParse(data);
  return parsed.success ? { ok: true, artifact: parsed.data } : INVALID;
}
