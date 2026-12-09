import { lstat, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  readContainedText,
  readContainedTextHashed,
  writeContainedText,
} from '../../platform/contained-read.js';
import { DOC_DIRS, EXCLUDED_DIRS } from '../../modules/project-context/constants.js';
import type {
  DocReadResult,
  DocumentSource,
  DocVersionedResult,
  DocWriteResult,
} from '../../modules/project-context/ports.js';

const EXCLUDED = new Set<string>(EXCLUDED_DIRS);
const DOC_DIR_SET = new Set<string>(DOC_DIRS);

/** Markdown documents under the doc directories of a clone, sorted by path. */
export async function discoverDocuments(
  cloneRoot: string,
): Promise<{ path: string; size: number }[]> {
  const out: { path: string; size: number }[] = [];
  const walk = async (rel: string, inDocDir: boolean): Promise<void> => {
    const entries = await readdir(join(cloneRoot, rel), { withFileTypes: true });
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (EXCLUDED.has(e.name)) continue;
        await walk(childRel, inDocDir || DOC_DIR_SET.has(e.name));
      } else if (e.isFile() && inDocDir && e.name.endsWith('.md')) {
        const info = await lstat(join(cloneRoot, childRel));
        out.push({ path: childRel, size: info.size });
      }
    }
  };
  await walk('', false);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Filesystem implementation of the `DocumentSource` port. */
export class FsDocumentSource implements DocumentSource {
  async discover(cloneRoot: string): Promise<{ path: string; size: number }[] | null> {
    try {
      const info = await stat(cloneRoot);
      if (!info.isDirectory()) return null;
    } catch {
      return null;
    }
    return discoverDocuments(cloneRoot);
  }

  readText(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<DocReadResult> {
    return readContainedText(cloneRoot, rel, opts);
  }

  readTextVersioned(
    cloneRoot: string,
    rel: string,
    opts: { maxBytes: number },
  ): Promise<DocVersionedResult> {
    return readContainedTextHashed(cloneRoot, rel, opts);
  }

  writeText(cloneRoot: string, rel: string, bytes: Uint8Array): Promise<DocWriteResult> {
    return writeContainedText(cloneRoot, rel, bytes);
  }
}
