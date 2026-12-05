import type { BlastOptions, BlastResult } from '../repo-intel/index.js';

/**
 * Blast Radius ports. They live in the consuming module (onion rule); the
 * Drizzle repository and the repo-intel facade satisfy them structurally.
 */

/** Locally persisted PR + its files, read as ONE snapshot (no GitHub call). */
export interface PrChangedFiles {
  repoId: string;
  number: number;
  headSha: string;
  /** Revision the persisted `pr_files` belong to; null = unknown. */
  filesHeadSha: string | null;
  files: string[];
}

export interface PrChangedFilesReader {
  /** Workspace-scoped lookup by repo + PR number. `undefined` = not in the local DB. */
  find(workspaceId: string, repoId: string, number: number): Promise<PrChangedFiles | undefined>;
}

/** The only repo-intel method blast needs (the facade, never its internals). */
export interface BlastSource {
  getBlastRadius(repoId: string, changedFiles: string[], opts?: BlastOptions): Promise<BlastResult>;
}
