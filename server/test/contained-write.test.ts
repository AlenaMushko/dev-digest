import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm, readdir, stat, chmod, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const failure = vi.hoisted(() => ({ rename: null as Error | null }));

vi.mock('node:fs/promises', async (orig) => {
  const actual = await orig<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (failure.rename) throw failure.rename;
      return actual.rename(...args);
    },
  };
});

import { writeContainedText } from '../src/platform/contained-read.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('writeContainedText', () => {
  let base: string;
  let clone: string;
  let outside: string;

  beforeEach(async () => {
    failure.rename = null;
    base = await mkdtemp(join(tmpdir(), 'dd-cwrite-'));
    clone = join(base, 'clone');
    outside = join(base, 'outside');
    await mkdir(join(clone, 'docs'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(clone, 'docs', 'ok.md'), 'old\n');
    await chmod(join(clone, 'docs', 'ok.md'), 0o640);
    await writeFile(join(outside, 'secret.md'), 'secret\n');
    await writeFile(join(base, 'x.md'), 'sibling\n');
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('AC-23 overwrites an existing file keeping mode 0640, via a non-.md temp that is gone afterwards', async () => {
    let during: string[] = [];
    const res = await writeContainedText(clone, 'docs/ok.md', enc('# new Привіт\n'), {
      beforeRename: async () => {
        during = await readdir(join(clone, 'docs'));
      },
    });
    expect(res).toEqual({ ok: true });
    expect(await readFile(join(clone, 'docs', 'ok.md'), 'utf8')).toBe('# new Привіт\n');
    expect((await stat(join(clone, 'docs', 'ok.md'))).mode & 0o777).toBe(0o640);
    const temps = during.filter((n) => n !== 'ok.md');
    expect(temps).toHaveLength(1);
    expect(temps[0]!.endsWith('.md')).toBe(false);
    expect(await readdir(join(clone, 'docs'))).toEqual(['ok.md']);
  });

  it('AC-23 writes exactly the given bytes (no BOM or line-ending changes, empty allowed)', async () => {
    await writeContainedText(clone, 'docs/ok.md', enc('a\r\nb'));
    expect((await readFile(join(clone, 'docs', 'ok.md'))).toString('utf8')).toBe('a\r\nb');
    expect(await writeContainedText(clone, 'docs/ok.md', new Uint8Array())).toEqual({ ok: true });
    expect((await readFile(join(clone, 'docs', 'ok.md'))).length).toBe(0);
  });

  it('AC-23 returns write_failed without leaking the path when rename fails, keeps old bytes, removes the temp', async () => {
    failure.rename = Object.assign(new Error(`ENOSPC: no space left, rename '${clone}/docs/x.tmp'`), { code: 'ENOSPC' });
    const res = await writeContainedText(clone, 'docs/ok.md', enc('new'));
    expect(res).toEqual({ ok: false, reason: 'write_failed' });
    expect(JSON.stringify(res)).not.toContain(clone);
    expect(await readFile(join(clone, 'docs', 'ok.md'), 'utf8')).toBe('old\n');
    expect(await readdir(join(clone, 'docs'))).toEqual(['ok.md']);
  });

  it('AC-23 refuses when the target is swapped for a symlink before rename, leaving the outside file intact', async () => {
    const res = await writeContainedText(clone, 'docs/ok.md', enc('pwned'), {
      beforeRename: async () => {
        await unlink(join(clone, 'docs', 'ok.md'));
        await symlink(join(outside, 'secret.md'), join(clone, 'docs', 'ok.md'));
      },
    });
    expect(res).toEqual({ ok: false, reason: 'invalid_path' });
    expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('secret\n');
    expect((await readdir(join(clone, 'docs'))).filter((n) => n !== 'ok.md')).toEqual([]);
  });

  it('AC-23 returns not_found for a missing target and creates nothing', async () => {
    expect(await writeContainedText(clone, 'docs/missing.md', enc('x'))).toEqual({ ok: false, reason: 'not_found' });
    expect(await readdir(join(clone, 'docs'))).toEqual(['ok.md']);
  });

  it('AC-27 refuses a target that is a symlink to a file outside the clone', async () => {
    await symlink(join(outside, 'secret.md'), join(clone, 'docs', 'evil.md'));
    const res = await writeContainedText(clone, 'docs/evil.md', enc('pwned'));
    expect(res).toEqual({ ok: false, reason: 'invalid_path' });
    expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('secret\n');
  });

  it('AC-27 refuses a target that is a symlink to another file inside the clone', async () => {
    await symlink('ok.md', join(clone, 'docs', 'alias.md'));
    const res = await writeContainedText(clone, 'docs/alias.md', enc('pwned'));
    expect(res).toEqual({ ok: false, reason: 'invalid_path' });
    expect(await readFile(join(clone, 'docs', 'ok.md'), 'utf8')).toBe('old\n');
  });

  it('AC-27 refuses a path through a symlinked ancestor directory', async () => {
    await symlink(outside, join(clone, 'linkdir'));
    const res = await writeContainedText(clone, 'linkdir/secret.md', enc('pwned'));
    expect(res).toEqual({ ok: false, reason: 'invalid_path' });
    expect(await readFile(join(outside, 'secret.md'), 'utf8')).toBe('secret\n');
    expect(await readdir(outside)).toEqual(['secret.md']);
  });

  it('AC-27 refuses traversal, absolute and NUL paths', async () => {
    for (const rel of ['../x.md', 'docs/../../x.md', join(base, 'x.md'), 'docs/ok.md\0.png']) {
      const res = await writeContainedText(clone, rel, enc('pwned'));
      expect(res.ok).toBe(false);
    }
    expect(await readFile(join(base, 'x.md'), 'utf8')).toBe('sibling\n');
  });
});
