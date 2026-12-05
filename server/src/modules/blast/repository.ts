import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import type { PrChangedFiles, PrChangedFilesReader } from './ports.js';

/**
 * Blast Radius data access (read-only). The PR row and its files are read in
 * one REPEATABLE READ transaction so `files_head_sha` and `pr_files` belong to
 * the same revision (server INSIGHTS: files can otherwise be newer than head).
 */
export class BlastRepository implements PrChangedFilesReader {
  constructor(private readonly db: Db) {}

  async find(workspaceId: string, repoId: string, number: number): Promise<PrChangedFiles | undefined> {
    return this.db.transaction(
      async (tx) => {
        const [pr] = await tx
          .select({
            id: t.pullRequests.id,
            repoId: t.pullRequests.repoId,
            number: t.pullRequests.number,
            headSha: t.pullRequests.headSha,
            filesHeadSha: t.pullRequests.filesHeadSha,
          })
          .from(t.pullRequests)
          .where(
            and(
              eq(t.pullRequests.workspaceId, workspaceId),
              eq(t.pullRequests.repoId, repoId),
              eq(t.pullRequests.number, number),
            ),
          );
        if (!pr) return undefined;
        const rows = await tx
          .select({ path: t.prFiles.path })
          .from(t.prFiles)
          .where(eq(t.prFiles.prId, pr.id))
          .orderBy(asc(t.prFiles.path));
        return {
          repoId: pr.repoId,
          number: pr.number,
          headSha: pr.headSha,
          filesHeadSha: pr.filesHeadSha,
          files: rows.map((r) => r.path),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
