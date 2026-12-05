import type { BlastRadius } from '@devdigest/shared';
import { NotFoundError } from '../../platform/errors.js';
import { toBlastRadius } from './helpers.js';
import type { BlastSource, PrChangedFilesReader } from './ports.js';

/**
 * Blast Radius — PR-scoped read over the prebuilt repo-intel index.
 * No GitHub call, no clone read, no AST, no LLM (facade runs `indexOnly`).
 */
export class BlastService {
  constructor(private readonly deps: { prs: PrChangedFilesReader; intel: BlastSource }) {}

  async get(workspaceId: string, repoId: string, number: number): Promise<BlastRadius> {
    const pr = await this.deps.prs.find(workspaceId, repoId, number);
    if (!pr) {
      throw new NotFoundError(
        `PR #${number} is not in the local DevDigest database for this repo; open it in DevDigest to sync it, then retry.`,
      );
    }
    // The changed-file list is trusted only when its revision is proven to be the PR head.
    const headSha = pr.filesHeadSha !== null && pr.filesHeadSha === pr.headSha ? pr.headSha : null;
    const blast = await this.deps.intel.getBlastRadius(pr.repoId, pr.files, { indexOnly: true });
    return toBlastRadius(blast, headSha);
  }
}
