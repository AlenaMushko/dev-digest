import type { BranchCommit } from '@devdigest/shared';
import type { CiDeps } from '../deps.js';
import { CI_BRANCH, repoRef } from './common.js';

/** Recorded paths absent from the new snapshot (R3 "obsolete set"); unrecorded paths are never listed. */
export function computeObsoleteSet(recorded: Record<string, string>, snapshotPaths: string[]): string[] {
  const keep = new Set(snapshotPaths);
  return Object.keys(recorded)
    .filter((p) => !keep.has(p))
    .sort();
}

export interface BranchInspection {
  head: string | null;
  openPrNumber: number | null;
  foreignCommits: BranchCommit[];
}

/**
 * Reads `devdigest/ci` and classifies commits after the installation's last SHA (AC-43..AC-47).
 * An open PR whose number equals the stored one is the installation's own PR: reused, no
 * foreign-commit scan. Otherwise every commit after `lastCommitSha` (or after the base branch
 * when none is recorded) is foreign.
 */
export async function inspectBranch(
  deps: CiDeps,
  input: { repo: string; lastCommitSha: string | null; storedPrNumber: number | null; base?: string },
): Promise<BranchInspection> {
  const github = await deps.github();
  const ref = repoRef(input.repo);
  const head = await github.getBranchHead(ref, CI_BRANCH);
  if (head === null) return { head, openPrNumber: null, foreignCommits: [] };
  const open = await github.findOpenPr(ref, CI_BRANCH);
  const openPrNumber = open?.number ?? null;
  if (open && input.storedPrNumber !== null && open.number === input.storedPrNumber) {
    return { head, openPrNumber, foreignCommits: [] };
  }
  const since = input.lastCommitSha ?? input.base ?? 'main';
  if (since === head) return { head, openPrNumber, foreignCommits: [] };
  const commits = await github.listBranchCommits(ref, { branch: CI_BRANCH, since });
  return { head, openPrNumber, foreignCommits: commits };
}
