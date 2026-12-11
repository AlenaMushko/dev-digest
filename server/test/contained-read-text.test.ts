import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readContainedText } from '../src/platform/contained-read.js';

/** F002: strict-UTF-8 contained read with refusal reasons (D4). */
describe('readContainedText', () => {
  let base: string;
  let clone: string;
  const opts = { maxBytes: 64 };

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'dd-ctext-'));
    clone = join(base, 'clone');
    await mkdir(join(clone, 'docs'), { recursive: true });
    await writeFile(join(base, 'secret.md'), '# secret outside the clone\n');
    await writeFile(join(clone, 'docs', 'ok.md'), '# Привіт\nbody\n');
    await writeFile(join(clone, 'docs', 'big.md'), 'x'.repeat(65));
    await writeFile(join(clone, 'docs', 'bin.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0xc3, 0x28]));
    await symlink(join(base, 'secret.md'), join(clone, 'docs', 'evil.md'));
    await symlink('ok.md', join(clone, 'docs', 'alias.md'));
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('AC-25 reads a regular file inside the clone', async () => {
    expect(await readContainedText(clone, 'docs/ok.md', opts)).toEqual({ ok: true, text: '# Привіт\nbody\n' });
  });

  it('AC-25 refuses a path escaping the clone, an absolute path and a NUL byte', async () => {
    for (const rel of ['../secret.md', '/etc/passwd', 'docs/ok.md\0.md', '']) {
      const r = await readContainedText(clone, rel, opts);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('unreadable');
    }
  });

  it('AC-30 reports not_found for a missing file', async () => {
    expect(await readContainedText(clone, 'docs/missing.md', opts)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('AC-30 reports too_large above maxBytes', async () => {
    expect(await readContainedText(clone, 'docs/big.md', opts)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('AC-30 reports unreadable for a directory', async () => {
    expect(await readContainedText(clone, 'docs', opts)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('AC-25 EC-8 a symlink pointing out of the clone is unreadable', async () => {
    expect(await readContainedText(clone, 'docs/evil.md', opts)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('AC-25 EC-8 a symlink staying inside the clone is read', async () => {
    const r = await readContainedText(clone, 'docs/alias.md', opts);
    expect(r.ok).toBe(true);
  });

  it('AC-30 EC-21 a non-UTF-8 file named .md is unreadable', async () => {
    expect(await readContainedText(clone, 'docs/bin.md', opts)).toEqual({ ok: false, reason: 'unreadable' });
  });
});
