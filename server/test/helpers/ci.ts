import { zipSync, strToU8 } from 'fflate';
import { stringify as yamlStringify } from 'yaml';
import { createHash } from 'node:crypto';
import type {
  BranchCommit,
  CiResultArtifact,
  CommitFilesFastForwardPayload,
  CommitFilesFastForwardResult,
  GitHubReviewPayload,
  LLMProvider,
  PrDetail,
  RepoAccess,
  RepoRef,
  RepoSecretPresence,
  RunArtifact,
  StructuredRequest,
  StructuredResult,
  WorkflowRunAttempt,
  WorkflowRunsPage,
} from '@devdigest/shared';
import { Review } from '@devdigest/shared';
import { MockGitHubClient } from '../../src/adapters/mocks.js';
import { StructuredOutputError } from '../../../reviewer-core/src/llm/openrouter.js';
import type { RunnerDeps } from '../../src/modules/ci/runner/main.js';

/**
 * Deterministic fixtures for the Export-to-CI acceptance tests: a recording GitHub
 * double (no network, no real writes), a fake LLM (no paid calls), sentinel secrets,
 * a fixed clock and a runner harness. Test-only; production code never imports it.
 */

export const FIXED_NOW = new Date('2026-12-18T12:00:00.000Z');
export const SENTINEL_LLM_KEY = 'sk-SENTINEL-openai-7f3a9c1e5b2d';
export const SENTINEL_GH_TOKEN = 'ghp_SENTINEL7f3a9c1e5b2d4a6c8e0f';
export const HEAD_SHA = 'a'.repeat(40);
export const BASE_SHA = 'b'.repeat(40);
export const REPO = 'acme/widgets';
export const REPO_ID = 4242;
export const sha256 = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');

// ---------------------------------------------------------------- zip / artifact fixtures
export function zipOf(entries: Record<string, string | Uint8Array>, level: 0 | 6 | 9 = 6): Uint8Array {
  const data: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(entries)) data[k] = typeof v === 'string' ? strToU8(v) : v;
  return zipSync(data, { level });
}

export function artifactOf(over: Partial<CiResultArtifact> = {}): CiResultArtifact {
  return {
    schema_version: 1,
    execution_status: 'completed',
    verdict: 'pass',
    error_code: null,
    findings_count: 0,
    critical: 0,
    warning: 0,
    suggestion: 0,
    blockers: 0,
    cost_usd: 0.002,
    duration_ms: 1500,
    review_event: 'approve',
    review_event_fallback: false,
    publish_status: 'posted',
    publish_error: null,
    repository: REPO,
    repository_id: REPO_ID,
    pr_number: 7,
    head_sha: HEAD_SHA,
    base_sha: BASE_SHA,
    workflow_run_id: 9001,
    run_attempt: 1,
    agent: 'security-reviewer',
    provider: 'openai',
    model: 'gpt-4.1',
    config_fingerprint: 'c'.repeat(64),
    runner_version: '1',
    ...over,
  } as CiResultArtifact;
}

// ---------------------------------------------------------------- GitHub double
export interface GhCall {
  method: string;
  args: unknown[];
}

export interface FakeGhOptions {
  access?: Partial<RepoAccess>;
  secret?: RepoSecretPresence | Error;
  /** Branch head per branch name; absent = branch does not exist. */
  heads?: Record<string, string>;
  /** Commits on devdigest/ci after `since`. */
  commits?: BranchCommit[];
  /** File bytes by `ref:path`; absent = null. */
  files?: Record<string, Uint8Array>;
  /** Result of the next commitFilesFastForward calls (default ok). */
  commitResult?: CommitFilesFastForwardResult | Error;
  /** Repositories (owner/name) whose commit step answers 403. */
  failRepos?: string[];
  /** Delay of every commitFilesFastForward (lets a test overlap two exports). */
  commitDelayMs?: number;
  /** Throw this from openPullRequest. */
  openPrError?: Error;
  openPrNumber?: number;
  existingPr?: { url: string; number?: number } | null;
  /** Delay of every listWorkflowRuns (lets a test overlap two syncs). */
  listDelayMs?: number;
  /** Pages of workflow runs; index = page-1. */
  runPages?: Array<WorkflowRunsPage | Error> | Error;
  attempts?: Record<string, WorkflowRunAttempt | Error>;
  artifacts?: Record<string, RunArtifact[] | Error>;
  downloads?: Record<number, Uint8Array | Error>;
  /** Successive `getPullRequest` answers (the last repeats). */
  pulls?: Array<Partial<PrDetail> | Error>;
  /** Scripted postReview outcomes (the last repeats); Error = reject. */
  reviewResults?: Array<{ id: string } | Error>;
  commentResult?: { id: string } | Error;
}

/**
 * Records every call with its arguments (repo, ref, paths, force-ness) and answers from
 * the scripted state. Every GitHub write goes through here, so tests can prove "nothing
 * else was written" (AC-4, AC-36, AC-38, AC-47).
 */
export class FakeCiGitHub extends MockGitHubClient {
  readonly calls: GhCall[] = [];
  private pullIdx = 0;
  private reviewIdx = 0;
  private pageIdx = 0;

  constructor(readonly o: FakeGhOptions = {}) {
    super({ login: 'octocat' });
  }

  private rec(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }
  callsOf(method: string): GhCall[] {
    return this.calls.filter((c) => c.method === method);
  }
  /** Every call that can modify the remote repository. */
  get writes(): GhCall[] {
    return this.calls.filter((c) =>
      ['commitFilesFastForward', 'commitFiles', 'openPullRequest', 'postReview', 'createIssueComment'].includes(
        c.method,
      ),
    );
  }

  override async getRepoAccess(repo: RepoRef): Promise<RepoAccess> {
    this.rec('getRepoAccess', repo);
    return {
      full_name: `${repo.owner}/${repo.name}`,
      id: REPO_ID,
      default_branch: 'main',
      owner_type: 'User',
      permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
      ...this.o.access,
    };
  }
  override async getRepoSecretPresence(repo: RepoRef, name: string): Promise<RepoSecretPresence> {
    this.rec('getRepoSecretPresence', repo, name);
    const s = this.o.secret ?? 'configured';
    if (s instanceof Error) throw s;
    return s;
  }
  override async getBranchHead(repo: RepoRef, branch: string): Promise<string | null> {
    this.rec('getBranchHead', repo, branch);
    return this.o.heads?.[branch] ?? null;
  }
  override async listBranchCommits(repo: RepoRef, opts: { branch: string; since: string }) {
    this.rec('listBranchCommits', repo, opts);
    return this.o.commits ?? [];
  }
  override async getFileContents(repo: RepoRef, path: string, ref: string) {
    this.rec('getFileContents', repo, path, ref);
    const bytes = this.o.files?.[`${ref}:${path}`];
    return bytes ? { sha256: sha256(bytes), bytes } : null;
  }
  override async commitFilesFastForward(
    repo: RepoRef,
    payload: CommitFilesFastForwardPayload,
  ): Promise<CommitFilesFastForwardResult> {
    this.rec('commitFilesFastForward', repo, payload);
    if (this.o.commitDelayMs) await new Promise((r) => setTimeout(r, this.o.commitDelayMs));
    if (this.o.failRepos?.includes(`${repo.owner}/${repo.name}`)) throw httpError(403, 'Resource not accessible by personal access token');
    const r = this.o.commitResult ?? { status: 'ok', sha: 'c0ffee'.padEnd(40, '0') };
    if (r instanceof Error) throw r;
    return r;
  }
  override async openPullRequest(repo: RepoRef, payload: Parameters<MockGitHubClient['openPullRequest']>[1]) {
    this.rec('openPullRequest', repo, payload);
    if (this.o.openPrError) throw this.o.openPrError;
    return { url: `https://github.com/${repo.owner}/${repo.name}/pull/${this.o.openPrNumber ?? 12}`, number: this.o.openPrNumber ?? 12 };
  }
  override async findOpenPr(repo: RepoRef, branch: string) {
    this.rec('findOpenPr', repo, branch);
    return this.o.existingPr ?? null;
  }
  override async listWorkflowRuns(repo: RepoRef, opts: { workflowFile: string; createdFrom: string; page: number }) {
    this.rec('listWorkflowRuns', repo, opts);
    if (this.o.listDelayMs) await new Promise((r) => setTimeout(r, this.o.listDelayMs));
    const p = this.o.runPages;
    if (p instanceof Error) throw p;
    const page = (p ?? [])[opts.page - 1] ?? { runs: [], has_more: false, rateLimit: null };
    this.pageIdx++;
    if (page instanceof Error) throw page;
    return page;
  }
  override async getWorkflowRunAttempt(repo: RepoRef, runId: number, attempt: number) {
    this.rec('getWorkflowRunAttempt', repo, runId, attempt);
    const a = this.o.attempts?.[`${runId}:${attempt}`];
    if (a instanceof Error) throw a;
    if (!a) throw new Error(`FakeCiGitHub: no scripted attempt ${runId}:${attempt}`);
    return a;
  }
  override async listRunArtifacts(repo: RepoRef, runId: number, attempt: number) {
    this.rec('listRunArtifacts', repo, runId, attempt);
    const a = this.o.artifacts?.[`${runId}:${attempt}`];
    if (a instanceof Error) throw a;
    return a ?? [];
  }
  override async downloadArtifact(repo: RepoRef, artifactId: number, maxBytes: number) {
    this.rec('downloadArtifact', repo, artifactId, maxBytes);
    const d = this.o.downloads?.[artifactId];
    if (d instanceof Error) throw d;
    if (!d) throw new Error(`FakeCiGitHub: no scripted download ${artifactId}`);
    return d;
  }
  override async getPullRequest(repo: RepoRef, n: number): Promise<PrDetail> {
    this.rec('getPullRequest', repo, n);
    const script = this.o.pulls ?? [{}];
    const item = script[Math.min(this.pullIdx++, script.length - 1)]!;
    if (item instanceof Error) throw item;
    const base = await super.getPullRequest(repo, n);
    return {
      ...base,
      head_sha: HEAD_SHA,
      base_sha: BASE_SHA,
      files_count: 1,
      files: [{ path: 'src/a.ts', additions: 2, deletions: 0, patch: '@@ -1,1 +1,3 @@\n a\n+b\n+c' }],
      ...item,
    } as PrDetail;
  }
  override async postReview(repo: RepoRef, n: number, review: GitHubReviewPayload) {
    this.rec('postReview', repo, n, review);
    const script = this.o.reviewResults ?? [{ id: 'rev-1' }];
    const item = script[Math.min(this.reviewIdx++, script.length - 1)]!;
    if (item instanceof Error) throw item;
    return item;
  }
  override async createIssueComment(repo: RepoRef, n: number, body: string) {
    this.rec('createIssueComment', repo, n, body);
    const r = this.o.commentResult ?? { id: 'c-1' };
    if (r instanceof Error) throw r;
    return r;
  }
}

/** Octokit-like HTTP error as the port surfaces it (`status` + `response.data`). */
export function httpError(
  status: number,
  message: string,
  errors: string[] = [],
  headers: Record<string, string> = {},
): Error {
  return Object.assign(new Error(message), {
    status,
    response: { data: { message, errors }, headers },
  });
}

// ---------------------------------------------------------------- fake LLM
export class FakeLlm implements LLMProvider {
  readonly id = 'openai' as const;
  readonly requests: StructuredRequest<unknown>[] = [];
  constructor(private script: Array<unknown | Error> = [{ verdict: 'approve', summary: 'ok', score: 95, findings: [] }]) {}
  async listModels() {
    return [];
  }
  async complete(): Promise<never> {
    throw new Error('FakeLlm.complete unused');
  }
  async embed(): Promise<number[][]> {
    return [];
  }
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.requests.push(req as StructuredRequest<unknown>);
    const item = this.script[Math.min(this.requests.length - 1, this.script.length - 1)];
    if (item instanceof Error) throw item;
    const parsed = req.schema.safeParse(item);
    if (!parsed.success) throw new StructuredOutputError(`structured output never validated: ${parsed.error.message}`, 'stop');
    return { data: parsed.data, model: req.model, tokensIn: 10, tokensOut: 5, costUsd: 0.004, raw: JSON.stringify(item), attempts: 1 };
  }
  get promptText(): string {
    return this.requests.flatMap((r) => r.messages.map((m) => `${m.role}:\n${m.content}`)).join('\n---\n');
  }
}

export function reviewWith(findings: Array<{ severity: 'CRITICAL' | 'WARNING' | 'SUGGESTION'; line?: number }>) {
  return Review.parse({
    verdict: findings.length ? 'comment' : 'approve',
    summary: 'summary',
    score: findings.length ? 50 : 95,
    findings: findings.map((f, i) => ({
      id: `f${i}`,
      severity: f.severity,
      category: 'bug',
      title: `Finding ${i}`,
      file: 'src/a.ts',
      start_line: f.line ?? 2,
      end_line: f.line ?? 2,
      rationale: 'because',
      confidence: 0.9,
    })),
  });
}

// ---------------------------------------------------------------- runner harness
export interface RunnerWorld {
  slug?: string;
  failOn?: 'never' | 'critical' | 'warning' | 'any';
  strategy?: 'single-pass' | 'map-reduce' | 'auto';
  provider?: 'openai' | 'openrouter' | 'anthropic';
  postAs?: 'github_review' | 'pr_comment' | 'none';
  skills?: Record<string, string>;
  manifestSkills?: string[];
  manifestSlugOverride?: string;
  eventHeadRepo?: string | null;
  eventBase?: string;
  env?: Record<string, string | undefined>;
  nodeVersion?: string;
  gh?: FakeGhOptions;
  llm?: Array<unknown | Error>;
  omit?: string[];
}

export function manifestText(w: RunnerWorld): string {
  return yamlStringify({
    name: w.manifestSlugOverride ?? w.slug ?? 'security-reviewer',
    provider: w.provider ?? 'openai',
    model: 'gpt-4.1',
    system_prompt: 'You are a careful reviewer.',
    skills: w.manifestSkills ?? Object.keys(w.skills ?? { 'owasp-top-10': 'x' }),
    strategy: w.strategy ?? 'single-pass',
    ci_fail_on: w.failOn ?? 'critical',
  });
}

export function runnerWorld(w: RunnerWorld = {}) {
  const slug = w.slug ?? 'security-reviewer';
  const skills = w.skills ?? { 'owasp-top-10': 'Check OWASP.' };
  const files = new Map<string, string>();
  files.set('/github/event.json', JSON.stringify({
    pull_request: {
      number: 7,
      head: { sha: HEAD_SHA, repo: w.eventHeadRepo === null ? null : { full_name: w.eventHeadRepo ?? REPO, id: REPO_ID } },
      base: { sha: BASE_SHA, ref: w.eventBase ?? 'main', repo: { full_name: REPO, id: REPO_ID } },
    },
    repository: { full_name: REPO, id: REPO_ID },
  }));
  files.set(`.devdigest/agents/${slug}.yaml`, manifestText({ ...w, slug }));
  for (const [k, v] of Object.entries(skills)) files.set(`.devdigest/skills/${k}.md`, v);
  files.set('.devdigest/memory.jsonl', '');
  // A decoy the runner must never enumerate or read (AC-56, AC-108).
  files.set('.devdigest/agents/other-agent.yaml', 'name: other\n');
  for (const o of w.omit ?? []) files.delete(o);

  const gh = new FakeCiGitHub(w.gh);
  const llm = new FakeLlm(w.llm);
  const written = new Map<string, string>();
  const reads: string[] = [];
  const logs: { stream: string; line: string }[] = [];
  const factoryCalls: { provider: string; apiKey: string; opts: { maxRetries: number } }[] = [];
  const deps: RunnerDeps = {
    env: {
      GITHUB_EVENT_PATH: '/github/event.json',
      GITHUB_REPOSITORY: REPO,
      GITHUB_RUN_ID: '9001',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_TOKEN: SENTINEL_GH_TOKEN,
      OPENAI_API_KEY: SENTINEL_LLM_KEY,
      OPENROUTER_API_KEY: SENTINEL_LLM_KEY,
      ...w.env,
    },
    readFile: async (p) => {
      reads.push(p);
      const v = files.get(p);
      return v === undefined ? null : new TextEncoder().encode(v);
    },
    writeFile: async (p, c) => void written.set(p, c),
    github: gh,
    llm: (provider, apiKey, opts) => {
      factoryCalls.push({ provider, apiKey, opts });
      return llm;
    },
    now: () => FIXED_NOW,
    argv: ['--agent', slug, '--post-as', w.postAs ?? 'github_review'],
    nodeVersion: w.nodeVersion ?? '22.11.0',
    log: (stream, line) => void logs.push({ stream, line }),
  };
  const artifact = (): Record<string, unknown> => {
    const raw = written.get('devdigest-result.json');
    if (raw === undefined) throw new Error('runner wrote no devdigest-result.json');
    return JSON.parse(raw);
  };
  return { deps, gh, llm, written, reads, logs, factoryCalls, artifact, slug, files };
}
