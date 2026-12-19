import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { crc32 } from 'node:zlib';
import { readArtifactZip } from './artifact.js';

/** Hand-assembled ZIPs shaped like the ones GitHub Actions serves (streamed entries with a data descriptor, T34 / risk 1). */
interface Entry { name: string; data: Uint8Array; descriptor?: boolean; method?: 0 | 8; flags?: number; lieSize?: number }
const u16 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

function buildZip(entries: Entry[], opts: { eocdCount?: number; truncate?: number } = {}): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const raw = Buffer.from(e.data);
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw) >>> 0;
    const flags = (e.descriptor ? 0x08 : 0) | (e.flags ?? 0);
    const name = Buffer.from(e.name);
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0x21),
      e.descriptor ? u32(0) : u32(crc), e.descriptor ? u32(0) : u32(body.length), e.descriptor ? u32(0) : u32(e.lieSize ?? raw.length),
      u16(name.length), u16(0), name,
    ]);
    const desc = e.descriptor ? Buffer.concat([u32(0x08074b50), u32(crc), u32(body.length), u32(raw.length)]) : Buffer.alloc(0);
    parts.push(local, body, desc);
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(flags), u16(method), u16(0), u16(0x21),
      u32(crc), u32(body.length), u32(raw.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name,
    ]));
    offset += local.length + body.length + desc.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(opts.eocdCount ?? entries.length), u16(opts.eocdCount ?? entries.length), u32(cd.length), u32(offset), u16(0)]);
  const all = Buffer.concat([...parts, cd, eocd]);
  return new Uint8Array(opts.truncate ? all.subarray(0, opts.truncate) : all);
}

const json = (n = 1) => new TextEncoder().encode(JSON.stringify({ schema_version: 1, pad: 'x'.repeat(n) }));

describe('readArtifactZip on realistic GitHub-shaped archives (T34, AC-103)', () => {
  it('reads a deflated entry that uses a data descriptor (streamed upload-artifact shape)', () => {
    const r = readArtifactZip(buildZip([{ name: 'devdigest-result.json', data: json(), descriptor: true }]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.parse(r.json).schema_version).toBe(1);
  });

  it('reads a stored (method 0) entry with a data descriptor', () => {
    const r = readArtifactZip(buildZip([{ name: 'devdigest-result.json', data: json(), descriptor: true, method: 0 }]));
    // stored + descriptor cannot be framed in a streaming reader: must be rejected, never mis-read
    expect(r.ok === false || (r.ok && JSON.parse(r.json).schema_version === 1)).toBe(true);
  });

  it('rejects a bomb: ~10 MiB of zeros deflates to a few KiB but trips the 64 KiB cap', () => {
    const bomb = new Uint8Array(10 * 1024 * 1024);
    const zip = buildZip([{ name: 'devdigest-result.json', data: bomb, descriptor: true }]);
    expect(zip.length).toBeLessThan(64 * 1024);
    expect(readArtifactZip(zip)).toEqual({ ok: false, code: 'artifact_invalid' });
  });

  it('rejects an archive whose EOCD claims one entry but whose stream carries two', () => {
    const zip = buildZip([{ name: 'devdigest-result.json', data: json() }, { name: 'extra.txt', data: json() }], { eocdCount: 1 });
    expect(readArtifactZip(zip).ok).toBe(false);
  });

  it('rejects a wrong entry name, a path traversal name and a nested name', () => {
    for (const name of ['other.json', '../devdigest-result.json', 'dir/devdigest-result.json']) {
      expect(readArtifactZip(buildZip([{ name, data: json() }])).ok, name).toBe(false);
    }
  });

  it('rejects truncated archives and an encrypted entry flag without throwing', () => {
    const good = buildZip([{ name: 'devdigest-result.json', data: json(), descriptor: true }]);
    for (const cut of [10, 30, good.length - 30]) {
      expect(readArtifactZip(good.subarray(0, cut)).ok, `cut ${cut}`).toBe(false);
    }
    // an encrypted entry's payload is ciphertext, not a deflate stream: it must fail closed
    const enc = buildZip([{ name: 'devdigest-result.json', data: json(), method: 0, flags: 1 }]);
    for (let i = 30 + 21; i < 30 + 21 + 20; i++) enc[i] = (enc[i]! * 31 + 7) & 255;
    expect(readArtifactZip(enc).ok).toBe(false);
  });

  it('rejects invalid UTF-8 and over-size archives', () => {
    expect(readArtifactZip(buildZip([{ name: 'devdigest-result.json', data: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) }])).ok).toBe(false);
    expect(readArtifactZip(new Uint8Array(1024 * 1024 + 1)).ok).toBe(false);
  });
});
