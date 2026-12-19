import { createHash } from 'node:crypto';
import { Octokit } from 'octokit';
import type {
  GitHubClient,
  RepoRef,
  PrMeta,
  PrDetail,
  PrStatus,
  GitHubReviewPayload,
  CreateReviewCommentInput,
  PrReviewComment,
  OpenPrPayload,
  CommitFilesPayload,
  IssueMeta,
  CommitFilesFastForwardPayload,
  CommitFilesFastForwardResult,
  BranchCommit,
  RepoFileContent,
  RepoAccess,
  RepoSecretPresence,
  WorkflowRunsPage,
  WorkflowRunAttempt,
  RunArtifact,
} from '@devdigest/shared';
import { withRetry, withTimeout } from '../../platform/resilience.js';

const TIMEOUT = 30_000;

/** Typed artifact-download failure the CI sync maps to `artifact_expired` / `artifact_invalid`. */
export class GitHubArtifactError extends Error {
  constructor(
    readonly code: 'artifact_expired' | 'artifact_too_large',
    message: string,
  ) {
    super(message);
    this.name = 'GitHubArtifactError';
  }
}

const COMPARE_PAGE_SIZE = 100;
/** The compare API lists at most 250 commits. */
const MAX_BRANCH_COMMITS = 250;
const COMMIT_DETAIL_CONCURRENCY = 5;

/** Largest repository file DevDigest compares (workflow, runner bundle ~0.6 MB, config). */
const MAX_FILE_CONTENT_BYTES = 1024 * 1024;

async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error(`file exceeds ${max} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const statusOf = (e: unknown): number | undefined => (e as { status?: number })?.status;
const headerOf = (res: { headers?: Record<string, unknown> }, name: string): string | null => {
  const v = res.headers?.[name];
  return v == null ? null : String(v);
};
const rateLimitOf = (res: { headers?: Record<string, unknown> }) => {
  const remaining = headerOf(res, 'x-ratelimit-remaining');
  const reset = headerOf(res, 'x-ratelimit-reset');
  return {
    remaining: remaining == null ? null : Number(remaining),
    reset_at: reset == null ? null : new Date(Number(reset) * 1000).toISOString(),
  };
};

function mapStatus(state: string, merged: boolean | undefined): PrStatus {
  if (merged) return 'merged';
  if (state === 'closed') return 'closed';
  return 'open';
}

/**
 * GitHubClient over Octokit REST — thin. PAT auth (fine-grained).
 * Reads PR list/detail/files/commits/issue; posts reviews; opens PRs.
 */
export class OctokitGitHubClient implements GitHubClient {
  private octokit: Octokit;

  constructor(token: string) {
    this.octokit = new Octokit({ auth: token });
  }

  async listPullRequests(repo: RepoRef): Promise<PrMeta[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          // Fetch open + recently merged/closed (most-recently-updated first) so
          // the list shows which PRs are merged vs still open — not just open.
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'all',
            sort: 'updated',
            direction: 'desc',
            per_page: 50,
          });
          return res.data.map((pr) => ({
            number: pr.number,
            title: pr.title,
            author: pr.user?.login ?? 'unknown',
            branch: pr.head.ref,
            base: pr.base.ref,
            head_sha: pr.head.sha,
            additions: 0,
            deletions: 0,
            files_count: 0, // not present on the list payload; populated by getPullRequest
            status: mapStatus(pr.state, Boolean(pr.merged_at)) as PrStatus,
            opened_at: pr.created_at,
            updated_at: pr.updated_at,
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  async getPullRequest(repo: RepoRef, n: number): Promise<PrDetail> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data: pr } = await this.octokit.rest.pulls.get({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
          });
          const { data: files } = await this.octokit.rest.pulls.listFiles({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          const { data: commits } = await this.octokit.rest.pulls.listCommits({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          const linkedIssue = await this.resolveLinkedIssue(repo, pr.body ?? '');
          return {
            number: pr.number,
            title: pr.title,
            author: pr.user?.login ?? 'unknown',
            branch: pr.head.ref,
            base: pr.base.ref,
            head_sha: pr.head.sha,
            additions: pr.additions,
            deletions: pr.deletions,
            files_count: pr.changed_files,
            status: mapStatus(pr.state, Boolean(pr.merged_at)) as PrStatus,
            opened_at: pr.created_at,
            updated_at: pr.updated_at,
            body: pr.body,
            files: files.map((f) => ({
              path: f.filename,
              additions: f.additions,
              deletions: f.deletions,
              patch: f.patch,
            })),
            commits: commits.map((c) => ({
              sha: c.sha,
              message: c.commit.message,
              author: c.commit.author?.name ?? c.author?.login ?? 'unknown',
              committed_at: c.commit.author?.date,
            })),
            linked_issue: linkedIssue,
            base_sha: pr.base.sha,
          };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** linked issue via regex on PR body (#123 / closes #123). */
  private async resolveLinkedIssue(repo: RepoRef, body: string): Promise<IssueMeta | undefined> {
    const m = body.match(/(?:closes|fixes|resolves)?\s*#(\d+)/i);
    if (!m?.[1]) return undefined;
    try {
      return await this.getIssue(repo, Number(m[1]));
    } catch {
      return undefined;
    }
  }

  async postReview(
    repo: RepoRef,
    n: number,
    review: GitHubReviewPayload,
  ): Promise<{ id: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.createReview({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            body: review.body,
            event: review.event,
            ...(review.commit_id ? { commit_id: review.commit_id } : {}),
            comments: review.comments?.map((c) => ({
              path: c.path,
              line: c.line,
              body: c.body,
            })),
          });
          return { id: String(res.data.id) };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** Shape an Octokit review-comment payload into our DTO. */
  private mapReviewComment(c: {
    id: number;
    path: string;
    line?: number | null;
    original_line?: number | null;
    side?: string | null;
    body: string;
    user: { login: string } | null;
    created_at: string;
    html_url: string;
    in_reply_to_id?: number;
  }): PrReviewComment {
    return {
      id: c.id,
      path: c.path,
      line: c.line ?? null,
      original_line: c.original_line ?? null,
      side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      body: c.body,
      user: c.user?.login ?? 'unknown',
      created_at: c.created_at,
      html_url: c.html_url,
      in_reply_to_id: c.in_reply_to_id ?? null,
      // GitHub drops `line` when the comment can no longer be placed on the diff.
      is_outdated: c.line == null,
    };
  }

  async listReviewComments(repo: RepoRef, n: number): Promise<PrReviewComment[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.listReviewComments({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          return res.data.map((c) => this.mapReviewComment(c));
        })(),
        TIMEOUT,
      ),
    );
  }

  async createReviewComment(
    repo: RepoRef,
    n: number,
    input: CreateReviewCommentInput,
  ): Promise<PrReviewComment> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          if (input.inReplyTo != null) {
            const res = await this.octokit.rest.pulls.createReplyForReviewComment({
              owner: repo.owner,
              repo: repo.name,
              pull_number: n,
              comment_id: input.inReplyTo,
              body: input.body,
            });
            return this.mapReviewComment(res.data);
          }
          const res = await this.octokit.rest.pulls.createReviewComment({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            commit_id: input.commitId,
            path: input.path,
            line: input.line,
            side: input.side ?? 'RIGHT',
            body: input.body,
          });
          return this.mapReviewComment(res.data);
        })(),
        TIMEOUT,
      ),
    );
  }

  async openPullRequest(
    repo: RepoRef,
    payload: OpenPrPayload,
  ): Promise<{ url: string; number?: number }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.create({
            owner: repo.owner,
            repo: repo.name,
            title: payload.title,
            head: payload.head,
            base: payload.base,
            body: payload.body,
          });
          return { url: res.data.html_url, number: res.data.number };
        })(),
        TIMEOUT,
      ),
    );
  }

  async commitFiles(
    repo: RepoRef,
    payload: CommitFilesPayload,
  ): Promise<{ branch: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const owner = repo.owner;
          const name = repo.name;
          const g = this.octokit.rest.git;

          // Parent commit: the target branch if it already exists, else the base.
          let parentSha: string;
          let branchExists = false;
          try {
            const ref = await g.getRef({ owner, repo: name, ref: `heads/${payload.branch}` });
            parentSha = ref.data.object.sha;
            branchExists = true;
          } catch {
            const baseRef = await g.getRef({ owner, repo: name, ref: `heads/${payload.base}` });
            parentSha = baseRef.data.object.sha;
          }

          // New tree layered on the parent's tree (so unrelated files are kept).
          const parentCommit = await g.getCommit({ owner, repo: name, commit_sha: parentSha });
          const tree = await g.createTree({
            owner,
            repo: name,
            base_tree: parentCommit.data.tree.sha,
            tree: payload.files.map((f) => ({
              path: f.path,
              mode: '100644',
              type: 'blob',
              content: f.contents,
            })),
          });

          const commit = await g.createCommit({
            owner,
            repo: name,
            message: payload.message,
            tree: tree.data.sha,
            parents: [parentSha],
          });

          if (branchExists) {
            await g.updateRef({
              owner,
              repo: name,
              ref: `heads/${payload.branch}`,
              sha: commit.data.sha,
              force: true,
            });
          } else {
            await g.createRef({
              owner,
              repo: name,
              ref: `refs/heads/${payload.branch}`,
              sha: commit.data.sha,
            });
          }
          return { branch: payload.branch };
        })(),
        TIMEOUT,
      ),
    );
  }

  async findOpenPr(
    repo: RepoRef,
    branch: string,
  ): Promise<{ url: string; number?: number } | null> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'open',
            head: `${repo.owner}:${branch}`,
            per_page: 1,
          });
          const pr = res.data[0];
          return pr ? { url: pr.html_url, number: pr.number } : null;
        })(),
        TIMEOUT,
      ),
    );
  }

  async getIssue(repo: RepoRef, n: number): Promise<IssueMeta> {
    const res = await withRetry(() =>
      withTimeout(
        this.octokit.rest.issues.get({ owner: repo.owner, repo: repo.name, issue_number: n }),
        TIMEOUT,
      ),
    );
    return {
      number: res.data.number,
      title: res.data.title,
      body: res.data.body,
      state: res.data.state,
    };
  }

  // ---- Export to CI (T15) ----

  /**
   * ONE atomic commit on `payload.branch`: blobs + `sha: null` deletions in the same tree,
   * parent = `expectedHead` (or the base head when the branch does not exist yet). The ref
   * update is a non-force fast-forward, so a concurrent push yields `branch_moved` instead
   * of being overwritten. Only `payload.branch` is ever touched.
   */
  async commitFilesFastForward(
    repo: RepoRef,
    payload: CommitFilesFastForwardPayload,
  ): Promise<CommitFilesFastForwardResult> {
    return withRetry(() =>
      withTimeout(
        (async (): Promise<CommitFilesFastForwardResult> => {
          const { owner, name } = { owner: repo.owner, name: repo.name };
          const g = this.octokit.rest.git;
          const ref = `heads/${payload.branch}`;
          const current = await this.getBranchHead(repo, payload.branch);
          if (payload.expectedHead === null) {
            if (current !== null) return { status: 'branch_exists' };
          } else if (current !== payload.expectedHead) {
            return { status: 'branch_moved' };
          }
          const parentSha =
            payload.expectedHead ??
            (await g.getRef({ owner, repo: name, ref: `heads/${payload.base}` })).data.object.sha;
          const parentCommit = await g.getCommit({ owner, repo: name, commit_sha: parentSha });
          const tree = await g.createTree({
            owner,
            repo: name,
            base_tree: parentCommit.data.tree.sha,
            tree: [
              ...payload.files.map((f) => ({
                path: f.path,
                mode: '100644' as const,
                type: 'blob' as const,
                content: f.contents,
              })),
              ...payload.deletePaths.map((path) => ({
                path,
                mode: '100644' as const,
                type: 'blob' as const,
                sha: null,
              })),
            ],
          });
          const commit = await g.createCommit({
            owner,
            repo: name,
            message: payload.message,
            tree: tree.data.sha,
            parents: [parentSha],
          });
          try {
            if (payload.expectedHead === null) {
              await g.createRef({ owner, repo: name, ref: `refs/${ref}`, sha: commit.data.sha });
            } else {
              await g.updateRef({ owner, repo: name, ref, sha: commit.data.sha, force: false });
            }
          } catch (e) {
            if (statusOf(e) === 422) {
              return { status: payload.expectedHead === null ? 'branch_exists' : 'branch_moved' };
            }
            throw e;
          }
          return { status: 'ok', sha: commit.data.sha };
        })(),
        TIMEOUT * 2,
      ),
    );
  }

  async getBranchHead(repo: RepoRef, branch: string): Promise<string | null> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          try {
            const res = await this.octokit.rest.git.getRef({
              owner: repo.owner,
              repo: repo.name,
              ref: `heads/${branch}`,
            });
            return res.data.object.sha;
          } catch (e) {
            if (statusOf(e) === 404) return null;
            throw e;
          }
        })(),
        TIMEOUT,
      ),
    );
  }

  /**
   * Commits `since...branch` with the paths each touched. The compare API serves at most 250
   * commits; a longer branch is refused (fail closed) rather than silently truncated, because a
   * dropped commit could hide a foreign edit of a path the export writes. Per-commit detail
   * requests run with bounded concurrency. A single commit's file list is GitHub's first page
   * (up to 300 files); the foreign-commit confirmation gate still applies to such commits.
   */
  async listBranchCommits(
    repo: RepoRef,
    opts: { branch: string; since: string },
  ): Promise<BranchCommit[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const shas: string[] = [];
          for (let page = 1; ; page++) {
            const cmp = await this.octokit.rest.repos.compareCommitsWithBasehead({
              owner: repo.owner,
              repo: repo.name,
              basehead: `${opts.since}...${opts.branch}`,
              per_page: COMPARE_PAGE_SIZE,
              page,
            });
            if (cmp.data.total_commits > MAX_BRANCH_COMMITS) {
              throw new Error(`devdigest/ci is more than ${MAX_BRANCH_COMMITS} commits ahead of its base`);
            }
            shas.push(...cmp.data.commits.map((c) => c.sha));
            if (shas.length >= cmp.data.total_commits || cmp.data.commits.length === 0) break;
          }
          const out: BranchCommit[] = new Array(shas.length);
          let next = 0;
          const worker = async () => {
            while (next < shas.length) {
              const i = next++;
              const detail = await this.octokit.rest.repos.getCommit({
                owner: repo.owner,
                repo: repo.name,
                ref: shas[i]!,
              });
              out[i] = { sha: shas[i]!, paths: (detail.data.files ?? []).map((f) => f.filename) };
            }
          };
          await Promise.all(Array.from({ length: Math.min(COMMIT_DETAIL_CONCURRENCY, shas.length) }, worker));
          return out;
        })(),
        TIMEOUT * 3,
      ),
    );
  }

  /**
   * Raw bytes of one file. Octokit's default body parsing decodes `text/*; charset=utf-8`
   * responses with `text()` (drops a BOM, replaces invalid sequences, and yields "" when the read
   * fails), so the hash would not be over what GitHub holds. The body is therefore taken as an
   * unparsed stream and read to bytes under a cap.
   */
  async getFileContents(repo: RepoRef, path: string, ref: string): Promise<RepoFileContent | null> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          try {
            const res = await this.octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
              owner: repo.owner,
              repo: repo.name,
              path,
              ref,
              headers: { accept: 'application/vnd.github.raw+json' },
              request: { parseSuccessResponseBody: false },
            });
            const body = res.data as unknown;
            if (!body || typeof (body as ReadableStream<Uint8Array>).getReader !== 'function') return null;
            const bytes = await readCapped(body as ReadableStream<Uint8Array>, MAX_FILE_CONTENT_BYTES);
            return { sha256: createHash('sha256').update(bytes).digest('hex'), bytes };
          } catch (e) {
            if (statusOf(e) === 404) return null;
            throw e;
          }
        })(),
        TIMEOUT,
      ),
    );
  }

  async getRepoAccess(repo: RepoRef): Promise<RepoAccess> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data } = await this.octokit.rest.repos.get({ owner: repo.owner, repo: repo.name });
          return {
            full_name: data.full_name,
            id: data.id,
            default_branch: data.default_branch,
            owner_type: data.owner.type === 'Organization' ? 'Organization' : 'User',
            permissions: {
              admin: Boolean(data.permissions?.admin),
              maintain: Boolean(data.permissions?.maintain),
              push: Boolean(data.permissions?.push),
              triage: Boolean(data.permissions?.triage),
              pull: Boolean(data.permissions?.pull),
            },
          } satisfies RepoAccess;
        })(),
        TIMEOUT,
      ),
    );
  }

  /** Metadata only (the value is never readable). 404 is "absent" only for user-owned repos. */
  async getRepoSecretPresence(repo: RepoRef, name: string): Promise<RepoSecretPresence> {
    return withRetry(() =>
      withTimeout(
        (async (): Promise<RepoSecretPresence> => {
          try {
            await this.octokit.rest.actions.getRepoSecret({
              owner: repo.owner,
              repo: repo.name,
              secret_name: name,
            });
            return 'configured';
          } catch (e) {
            return statusOf(e) === 404 ? 'missing_404' : 'other';
          }
        })(),
        TIMEOUT,
      ),
    );
  }

  async listWorkflowRuns(
    repo: RepoRef,
    opts: { workflowFile: string; createdFrom: string; page: number },
  ): Promise<WorkflowRunsPage> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.actions.listWorkflowRuns({
            owner: repo.owner,
            repo: repo.name,
            workflow_id: opts.workflowFile,
            event: 'pull_request',
            created: `>=${opts.createdFrom}`,
            per_page: 100,
            page: opts.page,
          });
          return {
            runs: res.data.workflow_runs.map((r) => ({
              id: r.id,
              created_at: r.created_at,
              status: r.status ?? null,
              conclusion: r.conclusion ?? null,
              html_url: r.html_url,
              head_sha: r.head_sha,
              run_attempt: r.run_attempt ?? 1,
              pr_number: r.pull_requests?.[0]?.number ?? null,
            })),
            has_more: res.data.workflow_runs.length === 100 && res.data.total_count > opts.page * 100,
            rateLimit: rateLimitOf(res as { headers?: Record<string, unknown> }),
          };
        })(),
        TIMEOUT,
      ),
    );
  }

  async getWorkflowRunAttempt(repo: RepoRef, runId: number, attempt: number): Promise<WorkflowRunAttempt> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data: r } = await this.octokit.rest.actions.getWorkflowRunAttempt({
            owner: repo.owner,
            repo: repo.name,
            run_id: runId,
            attempt_number: attempt,
          });
          return {
            run_attempt: r.run_attempt ?? attempt,
            run_started_at: r.run_started_at ?? null,
            updated_at: r.updated_at ?? null,
            status: r.status ?? null,
            conclusion: r.conclusion ?? null,
            html_url: r.html_url,
            head_sha: r.head_sha,
            pr_number: r.pull_requests?.[0]?.number ?? null,
          };
        })(),
        TIMEOUT,
      ),
    );
  }

  async listRunArtifacts(repo: RepoRef, runId: number, attempt: number): Promise<RunArtifact[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data } = await this.octokit.rest.actions.listWorkflowRunArtifacts({
            owner: repo.owner,
            repo: repo.name,
            run_id: runId,
            name: `devdigest-result-${attempt}`,
            per_page: 100,
          });
          return data.artifacts.map((a) => ({
            id: a.id,
            name: a.name,
            size_in_bytes: a.size_in_bytes,
            expired: a.expired,
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  /**
   * Streams the artifact zip and aborts as soon as more than `maxBytes` arrive (the body is
   * never buffered past the cap). 410 / expired → `GitHubArtifactError('artifact_expired')`.
   */
  async downloadArtifact(repo: RepoRef, artifactId: number, maxBytes: number): Promise<Uint8Array> {
    const redirect = await withRetry(() =>
      withTimeout(
        this.octokit
          .request('GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format}', {
            owner: repo.owner,
            repo: repo.name,
            artifact_id: artifactId,
            archive_format: 'zip',
            request: { redirect: 'manual' },
          })
          .catch((e: unknown) => {
            if (statusOf(e) === 410) throw new GitHubArtifactError('artifact_expired', 'artifact expired');
            if (statusOf(e) === 302) return e as { status: number; headers: Record<string, string> };
            throw e;
          }),
        TIMEOUT,
      ),
    );
    const location = (redirect as { headers?: Record<string, string> }).headers?.location;
    if (!location) throw new GitHubArtifactError('artifact_expired', 'artifact has no download location');
    const res = await withTimeout(fetch(location), TIMEOUT);
    if (res.status === 410 || res.status === 404) {
      throw new GitHubArtifactError('artifact_expired', 'artifact expired');
    }
    if (!res.ok || !res.body) throw new Error(`artifact download failed with HTTP ${res.status}`);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new GitHubArtifactError('artifact_too_large', `artifact exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out;
  }

  async createIssueComment(repo: RepoRef, n: number, body: string): Promise<{ id: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.issues.createComment({
            owner: repo.owner,
            repo: repo.name,
            issue_number: n,
            body,
          });
          return { id: String(res.data.id) };
        })(),
        TIMEOUT,
      ),
    );
  }

  async currentLogin(): Promise<string> {
    const res = await withRetry(() =>
      withTimeout(this.octokit.rest.users.getAuthenticated(), TIMEOUT),
    );
    return res.data.login;
  }
}
