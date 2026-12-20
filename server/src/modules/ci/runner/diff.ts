import type { GitHubClient, PrDetail, RepoRef, UnifiedDiff } from '@devdigest/shared';
import { parseUnifiedDiff } from '../../../adapters/git/diff-parser.js';
import type { PrEvent } from './event.js';
import { MAX_PATCH_BYTES, MAX_REVIEW_FILES } from './constants.js';

export type DiffOutcome =
  | { ok: true; pr: PrDetail; diff: UnifiedDiff }
  | { ok: false; code: 'diff_unavailable' | 'diff_too_large' | 'pr_revision_changed' };

const signature = (pr: PrDetail) =>
  JSON.stringify([
    pr.head_sha,
    pr.base_sha ?? null,
    pr.files_count,
    pr.files.map((f) => [f.path, f.additions, f.deletions, f.patch ?? null]),
  ]);

/**
 * R5 step 5: revision-bound diff fetch. Order matters — first revision check, size by
 * `changed_files` before any patch is used, completeness, patch size, then a second fetch that
 * must be identical (AC-97, AC-98, AC-105). Never reads the PR head from a checkout.
 */
export async function fetchRevisionBoundDiff(
  github: GitHubClient,
  repo: RepoRef,
  event: PrEvent,
): Promise<DiffOutcome> {
  let first: PrDetail;
  try {
    first = await github.getPullRequest(repo, event.prNumber);
  } catch {
    return { ok: false, code: 'pr_revision_changed' };
  }
  if (first.head_sha !== event.headSha || !first.base_sha || first.base_sha !== event.baseSha) {
    return { ok: false, code: 'pr_revision_changed' };
  }
  if (first.files_count > MAX_REVIEW_FILES) return { ok: false, code: 'diff_too_large' };
  const complete =
    first.files.length === first.files_count &&
    first.files.every((f) => f.additions + f.deletions === 0 || typeof f.patch === 'string');
  if (!complete) return { ok: false, code: 'diff_unavailable' };
  const patchBytes = first.files.reduce((n, f) => n + new TextEncoder().encode(f.patch ?? '').byteLength, 0);
  if (patchBytes > MAX_PATCH_BYTES) return { ok: false, code: 'diff_too_large' };

  let second: PrDetail;
  try {
    second = await github.getPullRequest(repo, event.prNumber);
  } catch {
    return { ok: false, code: 'pr_revision_changed' };
  }
  if (signature(first) !== signature(second)) return { ok: false, code: 'pr_revision_changed' };

  const raw = first.files
    .filter((f) => f.patch)
    .map((f) => `diff --git a/${f.path} b/${f.path}\n--- a/${f.path}\n+++ b/${f.path}\n${f.patch}`)
    .join('\n');
  return { ok: true, pr: first, diff: parseUnifiedDiff(raw) };
}
