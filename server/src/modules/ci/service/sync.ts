import type { CiResultArtifact, CiSyncStatus, GitHubClient, RepoRef, WorkflowRunSummary } from '@devdigest/shared';
import type { CiDeps } from '../deps.js';
import type { InstallationRow } from '../repository/installations.repo.js';
import type { CiRunRow } from '../repository/runs.repo.js';
import { fingerprintFiles } from '../runner/fingerprint.js';
import { MAX_ARTIFACT_ZIP_BYTES } from '../runner/constants.js';
import { readArtifactZip, validateArtifact } from './artifact.js';
import { attributeRun, type AttributionCandidate } from './attribution.js';
import { repoRef, stores } from './common.js';
import { currentFingerprint } from './read.js';
import { evaluateInstallationStatus } from './status.js';

const WORKFLOW_FILE = 'devdigest-review.yml';
const SCAN_WINDOW_MS = 30 * 24 * 3600 * 1000;
const MAX_PAGES = 10;

interface WorkspaceSync {
  running: boolean;
  status: CiSyncStatus;
}
const syncs = new Map<string, WorkspaceSync>();
const IDLE: CiSyncStatus = { status: 'idle', last_success_at: null, last_error_at: null, reset_at: null, error_code: null };
const stateOf = (ws: string): WorkspaceSync => {
  let s = syncs.get(ws);
  if (!s) syncs.set(ws, (s = { running: false, status: { ...IDLE } }));
  return s;
};

const statusOf = (e: unknown) => (e as { status?: number })?.status;
const headersOf = (e: unknown): Record<string, string> =>
  ((e as { response?: { headers?: Record<string, string> } })?.response?.headers ?? {}) as Record<string, string>;

/** A 403/429 carrying rate-limit headers (or message) → the time the limit resets (AC-81). */
function rateLimitReset(e: unknown, now: Date): Date | null {
  const status = statusOf(e);
  if (status !== 403 && status !== 429) return null;
  const h = headersOf(e);
  const limited = h['x-ratelimit-remaining'] === '0' || h['retry-after'] !== undefined || /rate limit/i.test((e as Error)?.message ?? '');
  if (!limited) return null;
  if (h['x-ratelimit-reset']) return new Date(Number(h['x-ratelimit-reset']) * 1000);
  if (h['retry-after']) return new Date(now.getTime() + Number(h['retry-after']) * 1000);
  return new Date(now.getTime() + 60_000);
}
class RateLimited extends Error {
  constructor(readonly resetAt: Date) {
    super('rate limited');
  }
}
const codeOf = (e: unknown): string => (e as { code?: string })?.code ?? 'sync_failed';

/** Starts a sync for the workspace, or returns `in_progress` when one is already running (AC-80). */
export async function startSync(deps: CiDeps, workspaceId: string): Promise<CiSyncStatus> {
  const s = stateOf(workspaceId);
  if (s.running) return { ...s.status, status: 'in_progress' };
  s.running = true;
  s.status = { ...s.status, status: 'in_progress' };
  void runSync(deps, workspaceId)
    .catch((e) => ({ ...s.status, status: 'error' as const, error_code: codeOf(e), last_error_at: new Date().toISOString() }))
    .then((done) => {
      s.status = done;
      s.running = false;
    });
  return { ...s.status };
}

export async function getSyncStatus(_deps: CiDeps, workspaceId: string): Promise<CiSyncStatus> {
  const s = stateOf(workspaceId);
  return { ...s.status, status: s.running ? 'in_progress' : s.status.status };
}

async function runSync(deps: CiDeps, workspaceId: string): Promise<CiSyncStatus> {
  const prev = stateOf(workspaceId).status;
  const now = new Date();
  const { installs } = stores(deps);
  let errorCode: string | null = null;
  let github: GitHubClient;
  try {
    github = await deps.github();
  } catch (e) {
    return { ...prev, status: 'error', error_code: codeOf(e) === 'sync_failed' ? 'github_token_missing' : codeOf(e), last_error_at: now.toISOString(), reset_at: null };
  }
  for (const inst of await installs.listLive(workspaceId)) {
    try {
      await syncInstallation(deps, github, workspaceId, inst, now);
    } catch (e) {
      if (e instanceof RateLimited) {
        return { ...prev, status: 'rate_limited', reset_at: e.resetAt.toISOString(), error_code: 'rate_limited', last_error_at: now.toISOString() };
      }
      errorCode ??= codeOf(e);
      await installs.recordSync(inst.id, { lastSyncErrorCode: codeOf(e), lastSyncErrorAt: now });
      deps.log?.('ci.sync.installation_failed', { installation: inst.id, error_code: codeOf(e) });
    }
  }
  return errorCode
    ? { ...prev, status: 'error', error_code: errorCode, last_error_at: now.toISOString(), reset_at: null }
    : { status: 'idle', last_success_at: now.toISOString(), last_error_at: prev.last_error_at, reset_at: null, error_code: null };
}

/** Re-throws a rate limit as `RateLimited`; any other error propagates unchanged. */
async function guarded<T>(fn: () => Promise<T>, now: Date): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const reset = rateLimitReset(e, now);
    if (reset) throw new RateLimited(reset);
    throw e;
  }
}

async function syncInstallation(
  deps: CiDeps,
  github: GitHubClient,
  ws: string,
  inst: InstallationRow,
  now: Date,
): Promise<void> {
  const { installs, runs, catalog } = stores(deps);
  const repo = repoRef(inst.repo);
  let repoId = inst.repoGithubId;
  if (repoId == null) {
    repoId = (await guarded(() => github.getRepoAccess(repo), now)).id;
    await installs.update(inst.id, { repoGithubId: repoId });
  }

  // ---- R4: observe the exported paths on the base branch --------------------------------
  const baseRef = inst.baseBranch ?? 'main';
  const found: { path: string; bytes: Uint8Array }[] = [];
  for (const path of Object.keys(inst.exportedFiles ?? {})) {
    const f = await guarded(() => github.getFileContents(repo, path, baseRef), now);
    if (f) found.push({ path, bytes: f.bytes });
  }
  const baseFingerprint = found.length > 0 ? fingerprintFiles(found) : null;
  let current: string | null = inst.exportedFingerprint;
  if (baseFingerprint !== null) {
    const agent = await catalog.agent(ws, inst.agentId);
    if (agent) current = await currentFingerprint(deps, agent, inst);
  }
  const status = evaluateInstallationStatus({
    current: inst.status,
    replaced: false,
    remoteOperationFailed: inst.status === 'error',
    baseFingerprint,
    exportedFingerprint: inst.exportedFingerprint,
    appliedFingerprint: inst.appliedFingerprint,
    currentFingerprint: current,
    openPr: inst.status === 'pending_pr' || inst.status === 'outdated',
    zipOnly: inst.status === 'manual',
  });
  const patch: Parameters<typeof installs.update>[1] = { status, lastSyncAt: now, lastSyncErrorCode: null, lastSyncErrorAt: null };
  let activatedAt = inst.activatedAt;
  if (status === 'active' && inst.status !== 'active') {
    patch.appliedFingerprint = inst.exportedFingerprint;
    activatedAt = inst.activatedAt ?? (await mergedAt(github, repo, inst, now));
    patch.activatedAt = activatedAt;
    for (const other of await installs.allForRepo(ws, inst.repo)) {
      if (other.id !== inst.id && other.status === 'replaced' && !other.supersededAt) {
        await installs.update(other.id, { supersededAt: activatedAt });
      }
    }
  }
  await installs.update(inst.id, patch);

  // ---- R9: pull the workflow runs ---------------------------------------------------------
  const fresh: InstallationRow = { ...inst, activatedAt };
  const candidates = (await installs.allForRepo(ws, inst.repo)).map(toCandidate);
  const windowStart = new Date(Math.min((inst.syncCursor ?? now).getTime(), now.getTime() - SCAN_WINDOW_MS));
  const counts = { ingested: 0, skipped: 0, errored: 0 };
  let newest: Date | null = null;
  let pendingOldest: Date | null = null;

  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await guarded(() => github.listWorkflowRuns(repo, { workflowFile: WORKFLOW_FILE, createdFrom: windowStart.toISOString(), page }), now);
    for (const run of res.runs) {
      const created = new Date(run.created_at);
      if (!newest || created > newest) newest = created;
      const stored = await runs.storedAttempts(repoId, run.id);
      for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
        if (stored.has(attempt)) {
          counts.skipped++;
          continue;
        }
        try {
          const row = await buildRow(deps, github, ws, fresh, repo, repoId, run, attempt, candidates, now);
          if (row === 'pending') throw new Error('attempt not completed');
          const out = await runs.ingest(row);
          if (out.created) counts.ingested++;
          else counts.skipped++;
        } catch (e) {
          if (e instanceof RateLimited) throw e;
          counts.errored++;
          if (!pendingOldest || created < pendingOldest) pendingOldest = created;
        }
      }
    }
    if (!res.has_more) break;
  }
  const cursor = pendingOldest ?? newest;
  if (cursor) await installs.recordSync(inst.id, { syncCursor: cursor });
  deps.log?.('ci.sync.installation', { installation: inst.id, repo: inst.repo, ...counts });
}

async function mergedAt(github: GitHubClient, repo: RepoRef, inst: InstallationRow, now: Date): Promise<Date> {
  if (inst.prNumber == null) return now;
  try {
    const pr = await github.getPullRequest(repo, inst.prNumber);
    return pr.status === 'merged' && pr.updated_at ? new Date(pr.updated_at) : now;
  } catch {
    return now;
  }
}

const toCandidate = (i: InstallationRow): AttributionCandidate => ({
  installationId: i.id,
  agentId: i.agentId,
  agentSlug: i.agentSlug ?? null,
  configFingerprint: i.configFingerprint ?? null,
  activatedAt: i.activatedAt ?? null,
  supersededAt: i.supersededAt ?? null,
});

/** Reads one attempt and turns it into the row to store; `'pending'` when it is not completed yet. */
async function buildRow(
  deps: CiDeps,
  github: GitHubClient,
  ws: string,
  inst: InstallationRow,
  repo: RepoRef,
  repoId: number,
  run: WorkflowRunSummary,
  attempt: number,
  candidates: AttributionCandidate[],
  now: Date,
): Promise<CiRunRow | 'pending'> {
  const { catalog } = stores(deps);
  const meta = await guarded(() => github.getWorkflowRunAttempt(repo, run.id, attempt), now);
  if (meta.status !== 'completed') return 'pending';
  const runCreatedAt = new Date(run.created_at);
  const ranAt = new Date(meta.run_started_at ?? run.created_at);
  const base = (over: Partial<CiRunRow['ci']> & { status: CiRunRow['status'] }): CiRunRow => ({
    workspaceId: ws,
    agentId: null,
    provider: null,
    model: null,
    ranAt,
    durationMs: null,
    findingsCount: null,
    blockers: null,
    costUsd: null,
    error: over.errorCode ?? null,
    status: over.status,
    ci: {
      ciInstallationId: null,
      repoFullName: inst.repo,
      repoGithubId: repoId,
      workflowRunId: run.id,
      runAttempt: attempt,
      prNumber: meta.pr_number ?? run.pr_number ?? null,
      headSha: meta.head_sha,
      baseSha: null,
      githubUrl: meta.html_url,
      verdict: null,
      reviewEvent: null,
      reviewEventFallback: null,
      publishStatus: null,
      publishError: null,
      errorCode: null,
      artifactSchemaVersion: null,
      configFingerprint: null,
      attribution: 'unattributed',
      agentName: null,
      agentSlug: null,
      runCreatedAt,
      ...over,
    },
  });
  const terminal = (code: string, status: CiRunRow['status'] = 'failed') => base({ status, errorCode: code });

  const artifacts = await guarded(() => github.listRunArtifacts(repo, run.id, attempt), now);
  const art = artifacts.find((a) => a.name === `devdigest-result-${attempt}`);
  if (!art) return terminal('artifact_missing', meta.conclusion === 'success' || meta.conclusion === 'skipped' ? 'skipped' : 'failed');
  if (art.expired) return terminal('artifact_expired');
  if (art.size_in_bytes > MAX_ARTIFACT_ZIP_BYTES) return terminal('artifact_invalid');

  let bytes: Uint8Array;
  try {
    bytes = await guarded(() => github.downloadArtifact(repo, art.id, MAX_ARTIFACT_ZIP_BYTES), now);
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === 'artifact_expired') return terminal('artifact_expired');
    if (code === 'artifact_too_large') return terminal('artifact_invalid');
    throw e; // network / 5xx: transient, nothing stored (AC-111)
  }
  const zip = readArtifactZip(bytes);
  if (!zip.ok) return terminal('artifact_invalid');
  const checked = validateArtifact(zip.json);
  if (!checked.ok) return terminal('artifact_invalid');
  const a = checked.artifact;
  if (mismatch(a, repoId, run.id, attempt, meta.pr_number ?? run.pr_number ?? null, meta.head_sha)) return terminal('artifact_mismatch');

  const who = attributeRun(a, runCreatedAt, candidates);
  const agent = who.agentId ? await catalog.agent(ws, who.agentId) : null;
  const matched = candidates.find((c) => c.installationId === who.installationId);
  return {
    ...base({
      status: a.execution_status,
      verdict: a.verdict,
      errorCode: a.error_code,
      reviewEvent: a.review_event,
      reviewEventFallback: a.review_event_fallback,
      publishStatus: a.publish_status,
      publishError: a.publish_error,
      artifactSchemaVersion: a.schema_version,
      configFingerprint: a.config_fingerprint,
      baseSha: a.base_sha,
      attribution: who.attribution,
      ciInstallationId: who.installationId,
      agentName: agent?.name ?? null,
      agentSlug: matched?.agentSlug ?? null,
    }),
    agentId: who.agentId,
    provider: a.provider,
    model: a.model,
    durationMs: a.duration_ms,
    findingsCount: a.findings_count,
    blockers: a.blockers,
    costUsd: a.cost_usd,
    error: a.error_code,
  };
}

/** AC-78: the artifact must describe exactly the workflow run attempt it was downloaded from. */
const mismatch = (a: CiResultArtifact, repoId: number, runId: number, attempt: number, pr: number | null, head: string): boolean =>
  a.repository_id !== repoId || a.workflow_run_id !== runId || a.run_attempt !== attempt || a.pr_number !== pr || a.head_sha !== head;

