import type { ContextDocType } from '@devdigest/shared';
import { EXCERPT_MAX_CHARS } from './constants.js';

const TYPED_DIRS: readonly string[] = ['specs', 'docs', 'insights'];

/** Document type from its path: nearest ancestor dir among specs|docs|insights, else other. */
export function docType(path: string): ContextDocType {
  const dirs = path.split('/').slice(0, -1);
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (TYPED_DIRS.includes(dirs[i]!)) return dirs[i] as ContextDocType;
  }
  return 'other';
}

/** First ATX heading (without `#`) plus the first non-empty paragraph after it, cut to 300 chars. */
export function buildExcerpt(text: string): string {
  const lines = text.split(/\r?\n/);
  const h = lines.findIndex((l) => /^#{1,6}\s/.test(l));
  const heading = h >= 0 ? lines[h]!.replace(/^#{1,6}\s+/, '').trim() : '';
  const para: string[] = [];
  for (const line of lines.slice(h + 1)) {
    if (line.trim() === '') {
      if (para.length) break;
      continue;
    }
    para.push(line);
  }
  return [heading, para.join('\n')].filter(Boolean).join('\n').slice(0, EXCERPT_MAX_CHARS);
}

/** Whether a repository-relative path may be attached or read. */
export function validateAttachPath(path: string): boolean {
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  if (path.includes('\0') || path.includes('\\')) return false;
  if (path.split('/').includes('..')) return false;
  return path.endsWith('.md');
}

/** Whether the text holds an unpaired UTF-16 surrogate (it would not survive UTF-8 encoding). */
export function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
