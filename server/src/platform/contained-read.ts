import { createHash, randomBytes } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';

/** Upper bound for a single file read off a checkout (sources, configs, docs). */
export const MAX_CHECKOUT_FILE_BYTES = 2 * 1024 * 1024;

type ContainedPath = { ok: true; real: string } | { ok: false; reason: 'escape' | 'not_found' };

/**
 * The single containment check: `rel` must be non-empty, relative, NUL-free and
 * resolve (after symlinks) strictly inside the clone. ENOENT -> `not_found`;
 * other fs errors propagate.
 */
async function resolveContainedPath(cloneRoot: string, rel: string): Promise<ContainedPath> {
  if (!rel || isAbsolute(rel) || rel.includes('\0')) return { ok: false, reason: 'escape' };
  try {
    const realRoot = await realpath(cloneRoot);
    const real = await realpath(resolve(realRoot, rel));
    if (real === realRoot || !real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) {
      return { ok: false, reason: 'escape' };
    }
    return { ok: true, real };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'not_found' };
    throw err;
  }
}

/**
 * Read a repository-relative file from a clone, or `null` when it can't be
 * read safely. A cloned repo is untrusted input — it can commit a symlink such
 * as `src/config.ts -> ../../../.env` that a plain `readFile(join(clone, rel))`
 * follows straight out of the checkout and into prompts, traces and the index.
 * Here the path must resolve (after symlinks) inside the clone, be a regular
 * file, and be at most `maxBytes`.
 *
 * Returns `null` for every refusal (escape, missing, directory, too big,
 * unreadable) — callers treat "no content" as "skip this file".
 */
export async function readContainedFile(
  cloneRoot: string,
  rel: string,
  opts: { maxBytes?: number } = {},
): Promise<string | null> {
  const maxBytes = opts.maxBytes ?? MAX_CHECKOUT_FILE_BYTES;
  try {
    const target = await resolveContainedPath(cloneRoot, rel);
    if (!target.ok) return null;
    const info = await stat(target.real);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(target.real, 'utf8');
  } catch {
    return null;
  }
}

export type ContainedTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' };

type ContainedBytes =
  | { ok: true; text: string; hash: string }
  | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' };

async function readContainedBytes(cloneRoot: string, rel: string, maxBytes: number): Promise<ContainedBytes> {
  try {
    const target = await resolveContainedPath(cloneRoot, rel);
    if (!target.ok) return { ok: false, reason: target.reason === 'not_found' ? 'not_found' : 'unreadable' };
    const info = await stat(target.real);
    if (!info.isFile()) return { ok: false, reason: 'unreadable' };
    if (info.size > maxBytes) return { ok: false, reason: 'too_large' };
    const bytes = await readFile(target.real);
    if (bytes.length > maxBytes) return { ok: false, reason: 'too_large' };
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text, hash: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

/** Like `readContainedFile` but strict UTF-8 and with a refusal reason. */
export async function readContainedText(
  cloneRoot: string,
  rel: string,
  opts: { maxBytes: number },
): Promise<ContainedTextResult> {
  const res = await readContainedBytes(cloneRoot, rel, opts.maxBytes);
  return res.ok ? { ok: true, text: res.text } : res;
}

export type ContainedHashedResult =
  | { ok: true; text: string; hash: string }
  | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' };

export type ContainedWriteResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' };

/** Like `readContainedText`, plus the SHA-256 (hex) of the same bytes. */
export async function readContainedTextHashed(
  cloneRoot: string,
  rel: string,
  opts: { maxBytes: number },
): Promise<ContainedHashedResult> {
  return readContainedBytes(cloneRoot, rel, opts.maxBytes);
}

/**
 * Atomic contained overwrite of an existing regular file: strict realpath
 * equality (no symlinks anywhere on the path), exclusive non-`.md` temp in the
 * target directory, mode preserved, lstat re-check, rename. Never throws and
 * never returns fs error text.
 */
export async function writeContainedText(
  cloneRoot: string,
  rel: string,
  bytes: Uint8Array,
  hooks?: { beforeRename?: () => Promise<void> },
): Promise<ContainedWriteResult> {
  if (!rel || isAbsolute(rel) || rel.includes('\0') || rel.split(/[\\/]/).includes('..')) {
    return { ok: false, reason: 'invalid_path' };
  }
  let expected: string;
  let mode: number;
  try {
    const realRoot = await realpath(cloneRoot);
    expected = resolve(realRoot, rel);
    if (!expected.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) {
      return { ok: false, reason: 'invalid_path' };
    }
    let real: string;
    try {
      real = await realpath(expected);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'not_found' };
      return { ok: false, reason: 'write_failed' };
    }
    if (real !== expected) return { ok: false, reason: 'invalid_path' };
    const st = await lstat(expected);
    if (!st.isFile()) return { ok: false, reason: 'invalid_path' };
    mode = st.mode & 0o7777;
  } catch {
    return { ok: false, reason: 'write_failed' };
  }

  const dir = dirname(expected);
  const tmp = resolve(dir, `.devdigest-save-${randomBytes(8).toString('hex')}.tmp`);
  let created = false;
  const cleanup = async () => {
    if (!created) return;
    try {
      await unlink(tmp);
    } catch {
      /* best effort */
    }
  };
  try {
    const fh = await open(tmp, 'wx', mode);
    created = true;
    try {
      if ((await realpath(dirname(tmp))) !== dir) {
        await fh.close();
        await cleanup();
        return { ok: false, reason: 'invalid_path' };
      }
      await fh.chmod(mode);
      await fh.writeFile(bytes);
    } catch (err) {
      await fh.close().catch(() => undefined);
      throw err;
    }
    await fh.close();
    await hooks?.beforeRename?.();
    const again = await lstat(expected);
    if (!again.isFile()) {
      await cleanup();
      return { ok: false, reason: 'invalid_path' };
    }
    await rename(tmp, expected);
    return { ok: true };
  } catch {
    await cleanup();
    return { ok: false, reason: 'write_failed' };
  }
}
