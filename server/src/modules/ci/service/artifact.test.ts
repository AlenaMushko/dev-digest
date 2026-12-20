import { describe, it, expect, vi, beforeEach } from 'vitest';

// Spy on fflate so the tests can prove HOW the untrusted zip is read: chunk size per
// push, early termination and that the whole-buffer APIs are never used (AC-103).
const spy = vi.hoisted(() => ({ pushes: [] as number[], syncCalls: 0 }));
vi.mock('fflate', async (orig) => {
  const m = await orig<typeof import('fflate')>();
  class SpyUnzip extends m.Unzip {
    override push(chunk: Uint8Array, final?: boolean) {
      spy.pushes.push(chunk.length);
      return super.push(chunk, final);
    }
  }
  return {
    ...m,
    Unzip: SpyUnzip,
    unzipSync: (...a: Parameters<typeof m.unzipSync>) => (spy.syncCalls++, m.unzipSync(...a)),
    unzip: (...a: Parameters<typeof m.unzip>) => (spy.syncCalls++, m.unzip(...a)),
  };
});

import { deflateSync } from 'fflate';
import { readArtifactZip, validateArtifact } from './artifact.js';
import {
  ARTIFACT_PUSH_CHUNK_BYTES,
  MAX_ARTIFACT_JSON_BYTES,
  MAX_ARTIFACT_ZIP_BYTES,
  RESULT_FILE,
} from '../runner/constants.js';
import { artifactOf, zipOf } from '../../../../test/helpers/ci.js';

const good = JSON.stringify(artifactOf());
const pushedTotal = () => spy.pushes.reduce((a, b) => a + b, 0);
beforeEach(() => {
  spy.pushes = [];
  spy.syncCalls = 0;
});

/** Lies about the uncompressed size in the local and central headers (declared small, real huge). */
function lieAboutSize(zip: Uint8Array, declared: number): Uint8Array {
  const z = Uint8Array.from(zip);
  const v = new DataView(z.buffer);
  for (let i = 0; i + 30 < z.length; i++) {
    if (v.getUint32(i, true) === 0x04034b50) v.setUint32(i + 22, declared, true);
    if (v.getUint32(i, true) === 0x02014b50) v.setUint32(i + 24, declared, true);
  }
  return z;
}

describe('readArtifactZip (AC-103)', () => {
  it('AC-103: reads exactly the entry devdigest-result.json in memory', () => {
    const r = readArtifactZip(zipOf({ [RESULT_FILE]: good }));
    expect(r).toEqual({ ok: true, json: good });
  });

  it('AC-103: never uses the whole-buffer unzip APIs on untrusted bytes', () => {
    readArtifactZip(zipOf({ [RESULT_FILE]: good }));
    expect(spy.syncCalls).toBe(0);
    expect(spy.pushes.length).toBeGreaterThan(0);
  });

  it('AC-103: every push to the inflater is at most ARTIFACT_PUSH_CHUNK_BYTES (256)', () => {
    readArtifactZip(zipOf({ [RESULT_FILE]: good.padEnd(8000, ' ') }));
    expect(Math.max(...spy.pushes)).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES);
  });

  it.each([
    ['an extra entry', { [RESULT_FILE]: good, 'extra.txt': 'x' }],
    ['a different entry name', { 'result.json': good }],
    ['a path-traversal entry name', { '../devdigest-result.json': good }],
    ['a nested entry name', { 'dir/devdigest-result.json': good }],
  ])('AC-103: %s → artifact_invalid', (_n, entries) => {
    expect(readArtifactZip(zipOf(entries))).toEqual({ ok: false, code: 'artifact_invalid' });
  });

  it('AC-103: a multi-entry archive is rejected before any byte is inflated', () => {
    readArtifactZip(zipOf({ [RESULT_FILE]: good, b: 'x', c: 'y' }));
    expect(pushedTotal()).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES * 2);
  });

  it('AC-77: a zip larger than 1 MiB is rejected without being parsed', () => {
    const big = new Uint8Array(MAX_ARTIFACT_ZIP_BYTES + 1);
    expect(readArtifactZip(big)).toEqual({ ok: false, code: 'artifact_invalid' });
    expect(spy.pushes.length).toBe(0);
  });

  it.each([
    ['empty bytes', new Uint8Array(0)],
    ['random bytes', Uint8Array.from({ length: 512 }, (_, i) => (i * 31) % 251)],
    ['a truncated zip', zipOf({ [RESULT_FILE]: good }).slice(0, 40)],
  ])('AC-103: %s → artifact_invalid, never throws', (_n, bytes) => {
    expect(readArtifactZip(bytes as Uint8Array)).toEqual({ ok: false, code: 'artifact_invalid' });
  });

  it('AC-103: a decompression bomb (256 MiB of zeros) stops after the 64 KiB cap with a tiny number of pushes', () => {
    const bomb = zipOf({ [RESULT_FILE]: new Uint8Array(256 * 1024 * 1024) }, 9);
    expect(bomb.length).toBeLessThanOrEqual(MAX_ARTIFACT_ZIP_BYTES);
    expect(readArtifactZip(bomb)).toEqual({ ok: false, code: 'artifact_invalid' });
    // Early termination: the compressed input is not consumed to the end, and each push is bounded.
    expect(Math.max(...spy.pushes)).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES);
    expect(pushedTotal()).toBeLessThan(bomb.length);
    expect(pushedTotal()).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES * 16);
  });

  it('AC-103: a header that lies about the uncompressed size is still capped by the byte counter', () => {
    const real = zipOf({ [RESULT_FILE]: new Uint8Array(32 * 1024 * 1024) }, 9);
    const lying = lieAboutSize(real, 10);
    expect(readArtifactZip(lying)).toEqual({ ok: false, code: 'artifact_invalid' });
    expect(Math.max(...spy.pushes)).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES);
    expect(pushedTotal()).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES * 16);
  });

  it('AC-103: a result of exactly 64 KiB is accepted, one byte more is rejected (boundary)', () => {
    const at = 'x'.repeat(MAX_ARTIFACT_JSON_BYTES);
    expect(readArtifactZip(zipOf({ [RESULT_FILE]: at })).ok).toBe(true);
    expect(readArtifactZip(zipOf({ [RESULT_FILE]: at + 'x' })).ok).toBe(false);
  });

  it('AC-103: incompressible-but-valid input never needs more than the chunk bound per push', () => {
    const noisy = Uint8Array.from({ length: 40_000 }, (_, i) => (i * 2654435761) >>> 24);
    readArtifactZip(zipOf({ [RESULT_FILE]: noisy }, 0));
    expect(Math.max(...spy.pushes)).toBeLessThanOrEqual(ARTIFACT_PUSH_CHUNK_BYTES);
  });

  it('AC-103: raw deflate data with a forged entry count is rejected', () => {
    expect(readArtifactZip(deflateSync(new Uint8Array(1000)))).toEqual({ ok: false, code: 'artifact_invalid' });
  });
});

describe('validateArtifact (AC-77, AC-79)', () => {
  it('AC-77: accepts a valid artifact and returns it parsed', () => {
    const r = validateArtifact(good);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.artifact.verdict).toBe('pass');
  });

  it('AC-77: JSON over 64 KiB → artifact_invalid', () => {
    const big = JSON.stringify({ ...artifactOf(), publish_error: 'x'.repeat(MAX_ARTIFACT_JSON_BYTES) });
    expect(validateArtifact(big)).toEqual({ ok: false, code: 'artifact_invalid' });
  });

  it('AC-77: non-JSON and non-object JSON → artifact_invalid', () => {
    for (const t of ['not json', '[]', 'null', '"x"', '']) {
      expect(validateArtifact(t)).toEqual({ ok: false, code: 'artifact_invalid' });
    }
  });

  it('AC-77: a missing required field → artifact_invalid', () => {
    const { repository: _r, ...rest } = artifactOf();
    expect(validateArtifact(JSON.stringify(rest))).toEqual({ ok: false, code: 'artifact_invalid' });
  });

  it('AC-79: completed with a null or invalid verdict → artifact_invalid, never pass', () => {
    for (const verdict of [null, 'ok', 'PASS', 1]) {
      const r = validateArtifact(JSON.stringify({ ...artifactOf(), verdict }));
      expect(r).toEqual({ ok: false, code: 'artifact_invalid' });
    }
  });

  it('AC-77: a failed artifact that carries a verdict → artifact_invalid', () => {
    const j = JSON.stringify(artifactOf({ execution_status: 'failed', verdict: 'pass', error_code: 'llm_error' }));
    expect(validateArtifact(j)).toEqual({ ok: false, code: 'artifact_invalid' });
  });
});
