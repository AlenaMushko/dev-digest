/** Project Context (F002) — data only. */

/** Largest document (bytes) read and injected. */
export const MAX_DOC_BYTES = 65536;
/** Max attachments per owner and repo. */
export const MAX_ATTACHMENTS = 50;
/** Excerpt length (characters) in the document list. */
export const EXCERPT_MAX_CHARS = 300;
/** Directory names (at any depth) whose markdown files are discoverable. */
export const DOC_DIRS = ['specs', 'docs', 'insights'] as const;
/** Directories never walked (copy of the repo-intel list; AC-2). */
export const EXCLUDED_DIRS = [
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  'out',
  'vendor',
  '.git',
] as const;
/** Fixed 500 message for a failed save: never carries fs details or paths. */
export const SAVE_WRITE_FAILED_MESSAGE = 'Could not save the document';
