import type { CiExport, CiExportInput } from '@devdigest/shared';
import type { CiAgentRequest, CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import type { InstallationRow } from '../repository/installations.repo.js';
import { toInstallation } from '../repository/installations.repo.js';
import type { CiAgentRow } from '../repository/prompt-skills.repo.js';
import {
  CI_BRANCH,
  PR_TITLE,
  formatVersionOf,
  githubFailure,
  guardRequest,
  ownershipRecord,
  repoRef,
  snapshotFor,
  stores,
  withLock,
  type AgentSnapshot,
} from './common.js';
import { computeObsoleteSet, inspectBranch } from './ownership.js';
import { validateWorkflow } from './validate-workflow.js';

/** Recorded paths of the installations an export supersedes, minus what the new snapshot rewrites. */
function obsoleteRecord(recorded: Record<string, string>[], snapshotPaths: string[]): Record<string, string> {
  const merged = Object.assign({}, ...recorded) as Record<string, string>;
  return Object.fromEntries(computeObsoleteSet(merged, snapshotPaths).map((p) => [p, merged[p]!]));
}

/**
 * `POST /agents/:id/export-ci` (R2): validate → one non-force fast-forward commit on
 * `devdigest/ci` → a PR titled "Add DevDigest CI review". Installation state is written only
 * after the commit succeeded (AC-38); a PR failure after it is stored as `error` (AC-39).
 */
export async function exportViaPr(deps: CiDeps, req: CiAgentRequest): Promise<CiExport> {
  const { body } = req;
  const { agent } = await guardRequest(deps, req);
  if (body.base === CI_BRANCH) throw new CiError('invalid_base', `invalid_base: the base branch cannot be ${CI_BRANCH}`);
  if (body.workflow_yaml != null) {
    const v = validateWorkflow(body.workflow_yaml);
    if (!v.ok) throw new CiError('workflow_invalid', `workflow_invalid: ${v.reason}`);
  }
  const lockKey = `${req.workspaceId}:${body.repo}`;
  return withLock(lockKey, () => new CiError('export_in_progress', 'export_in_progress'), async () => {
    const snap = await snapshotFor(deps, agent, body);
    if (body.expected_fingerprint !== null && body.expected_fingerprint !== snap.fingerprint) {
      throw new CiError('snapshot_stale', 'snapshot_stale: the agent changed since the preview');
    }
    return runExport(deps, req, agent, snap);
  });
}

async function runExport(deps: CiDeps, req: CiAgentRequest, agent: CiAgentRow, snap: AgentSnapshot): Promise<CiExport> {
  const { body, workspaceId } = req;
  const { installs } = stores(deps);
  const existing = await installs.activeForRepo(workspaceId, body.repo);
  const own = existing && existing.agentId === agent.id ? existing : null;
  const replaced = existing && existing.agentId !== agent.id ? existing : null;
  if (replaced && !body.confirm_replace) {
    throw new CiError('installation_exists', 'installation_exists: another agent already runs on this repository', { agent_id: replaced.agentId });
  }

  const github = await deps.github();
  const ref = repoRef(body.repo);
  const snapshotPaths = snap.files.map((f) => f.path);

  const inspection = await inspectBranch(deps, {
    repo: body.repo,
    lastCommitSha: own?.lastCommitSha ?? null,
    storedPrNumber: own?.prNumber ?? null,
    base: body.base,
  }).catch((e) => {
    throw githubFailure(e);
  });
  const resume =
    own?.status === 'error' &&
    own.errorCode === 'pr_create_failed' &&
    inspection.head !== null &&
    inspection.head === own.lastCommitSha &&
    own.exportedFingerprint === snap.fingerprint;

  if (!resume && inspection.foreignCommits.length > 0) {
    const touched = new Set(inspection.foreignCommits.flatMap((c) => c.paths));
    const clash = snapshotPaths.filter((p) => touched.has(p));
    const details = { commits: inspection.foreignCommits };
    if (clash.length > 0) throw new CiError('branch_conflict_paths', 'branch_conflict_paths: a foreign commit touched files this export writes', { ...details, paths: clash });
    if (!body.confirm_branch_reuse) throw new CiError('branch_conflict', 'branch_conflict: devdigest/ci holds commits that are not DevDigest\'s', details);
  }

  // Ownership: delete only recorded paths that are absent from the new snapshot, and only when
  // the content on the branch still matches what DevDigest wrote (AC-106, AC-107).
  const recorded = obsoleteRecord([own?.exportedFiles ?? {}, replaced?.exportedFiles ?? {}], snapshotPaths);
  const deletePaths: string[] = [];
  if (!resume) {
    const conflicts: string[] = [];
    const readRef = inspection.head ?? body.base;
    for (const [path, sha] of Object.entries(recorded)) {
      const file = await github.getFileContents(ref, path, readRef).catch((e) => {
        throw githubFailure(e);
      });
      if (!file) continue; // already gone
      if (file.sha256 !== sha) conflicts.push(path);
      else deletePaths.push(path);
    }
    if (conflicts.length > 0) throw new CiError('owned_files_conflict', 'owned_files_conflict: DevDigest-written files were edited', { paths: conflicts });
  }

  const access = await github.getRepoAccess(ref).catch((e) => {
    throw githubFailure(e);
  });
  let commitSha = own?.lastCommitSha ?? null;
  if (!resume) {
    let result: Awaited<ReturnType<typeof github.commitFilesFastForward>>;
    try {
      result = await github.commitFilesFastForward(ref, {
        branch: CI_BRANCH,
        base: body.base,
        expectedHead: inspection.head,
        message: PR_TITLE,
        files: snap.files.map((f) => ({ path: f.path, contents: f.contents })),
        deletePaths,
      });
    } catch (e) {
      throw githubFailure(e);
    }
    if (result.status === 'branch_moved') throw new CiError('branch_moved', 'branch_moved: devdigest/ci changed while exporting; nothing was written');
    if (result.status === 'branch_exists') throw new CiError('branch_conflict', 'branch_conflict: devdigest/ci was created while exporting');
    if (result.status !== 'ok') throw new CiError('branch_moved', 'branch_moved');
    commitSha = result.sha;
  }

  const base = {
    workspaceId,
    agentId: agent.id,
    repo: body.repo,
    repoGithubId: access.id,
    targetType: body.target,
    baseBranch: access.default_branch,
    branch: CI_BRANCH,
    lastCommitSha: commitSha,
    options: { triggers: body.triggers, post_as: body.post_as, target: body.target },
    workflowYaml: snap.workflow,
    agentVersion: agent.version,
    agentSlug: sanitizeSlug(agent.name),
    workflowFormatVersion: formatVersionOf(snap.workflow),
    exportedFingerprint: snap.fingerprint,
    exportedFiles: ownershipRecord(snap.files),
    configFingerprint: snap.configFingerprint,
  };

  let pr: { url: string; number?: number };
  try {
    const open = inspection.openPrNumber !== null || resume ? await github.findOpenPr(ref, CI_BRANCH) : null;
    pr =
      open ??
      (await github.openPullRequest(ref, {
        title: PR_TITLE,
        head: CI_BRANCH,
        base: access.default_branch,
        body: 'Adds the DevDigest review agent, its skills and the GitHub Actions workflow.',
      }));
  } catch (e) {
    await persist(installs, own, replaced, { ...base, status: 'error', errorCode: 'pr_create_failed' });
    throw new CiError('pr_create_failed', `pr_create_failed: the commit ${commitSha} was pushed but the pull request could not be opened (${e instanceof Error ? e.message : 'unknown error'})`);
  }

  const row = await persist(installs, own, replaced, {
    ...base,
    status: 'pending_pr',
    prUrl: pr.url,
    prNumber: pr.number ?? null,
    errorCode: null,
  });
  return {
    installation: toInstallation(row, undefined),
    files: snap.files,
    pr_url: pr.url,
    pr_number: pr.number ?? null,
    fingerprint: snap.fingerprint,
    deleted_paths: deletePaths,
  };
}

const sanitizeSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';

async function persist(
  installs: ReturnType<typeof stores>['installs'],
  own: InstallationRow | null,
  replaced: InstallationRow | null,
  values: Omit<Parameters<typeof installs.insert>[0], 'id'>,
): Promise<InstallationRow> {
  if (own) {
    await installs.update(own.id, values);
    return (await installs.byId(own.workspaceId!, own.id))!;
  }
  return installs.installReplacing(replaced?.id ?? null, values);
}

export type { CiExportInput };
