import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readContainedTextHashed } from '../src/platform/contained-read.js';

describe('readContainedTextHashed', () => {
  let base: string;
  let clone: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'dd-chash-'));
    clone = join(base, 'clone');
    await mkdir(join(clone, 'docs'), { recursive: true });
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('returns text and the SHA-256 hex of the same bytes', async () => {
    const bytes = Buffer.from('# Привіт\r\n', 'utf8');
    await writeFile(join(clone, 'docs', 'a.md'), bytes);
    const res = await readContainedTextHashed(clone, 'docs/a.md', { maxBytes: 1024 });
    expect(res).toEqual({
      ok: true,
      text: '# Привіт\r\n',
      hash: createHash('sha256').update(bytes).digest('hex'),
    });
  });

  it('too_large has no hash', async () => {
    await writeFile(join(clone, 'docs', 'a.md'), 'x'.repeat(50));
    const res = await readContainedTextHashed(clone, 'docs/a.md', { maxBytes: 10 });
    expect(res).toEqual({ ok: false, reason: 'too_large' });
  });

  it('invalid UTF-8 is unreadable without hash', async () => {
    await writeFile(join(clone, 'docs', 'a.md'), Buffer.from([0xff, 0xfe, 0x41]));
    const res = await readContainedTextHashed(clone, 'docs/a.md', { maxBytes: 1024 });
    expect(res).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('missing file is not_found', async () => {
    const res = await readContainedTextHashed(clone, 'docs/none.md', { maxBytes: 1024 });
    expect(res).toEqual({ ok: false, reason: 'not_found' });
  });
});
