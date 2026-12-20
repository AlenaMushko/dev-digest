import type { CiCheckState, CiPreflight, CiSecretState, RepoAccess } from '@devdigest/shared';
import type { CiAgentRequest, CiDeps } from '../deps.js';
import { providerSecretName } from '../provider.js';
import { CI_BRANCH, guardRequest, repoRef, stores } from './common.js';

export { providerSecretName } from '../provider.js';

const UNKNOWN_CHECKS: CiPreflight['checks'] = {
  pat_present: 'unknown',
  repo_readable: 'unknown',
  branch_write: 'unknown',
  workflow_write: 'unknown',
  pr_create: 'unknown',
  actions_read: 'unknown',
};

async function secretState(
  deps: CiDeps,
  repo: string,
  name: string,
  access: RepoAccess | null,
): Promise<CiSecretState> {
  if (!access) return 'unknown';
  try {
    const presence = await (await deps.github()).getRepoSecretPresence(repoRef(repo), name);
    if (presence === 'configured') return 'configured';
    // 404 means "absent" only for user-owned repositories; organization secrets cannot be checked.
    if (presence === 'missing_404' && access.owner_type === 'User') return 'missing';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** PAT checks, secret presence and branch state for a repository (reads only, never writes). */
export async function runPreflight(deps: CiDeps, req: CiAgentRequest): Promise<CiPreflight> {
  const { agent } = await guardRequest(deps, req, { providerGate: false });
  const { installs, catalog } = stores(deps);
  const repo = req.body.repo;
  const secretName = providerSecretName(agent.provider);

  const existing = await installs.activeForRepo(req.workspaceId, repo);
  const existingOwner = existing ? await catalog.agent(req.workspaceId, existing.agentId) : null;
  const existing_installation = existing
    ? { id: existing.id, agent_id: existing.agentId, agent_name: existingOwner?.name ?? null, status: existing.status ?? null }
    : null;
  const base = { repo, default_branch: null as string | null, existing_installation, branch: null as CiPreflight['branch'] };

  if (!secretName) {
    return { ...base, error_code: 'provider_unsupported', checks: UNKNOWN_CHECKS, can_open_pr: false, blocked_reason: `Provider ${agent.provider} is not supported in CI`, secrets: [] };
  }

  const pat = Boolean(await deps.secrets.get('GITHUB_TOKEN'));
  if (!pat) {
    return {
      ...base,
      error_code: null,
      checks: { ...UNKNOWN_CHECKS, pat_present: 'missing' },
      can_open_pr: false,
      blocked_reason: 'No GitHub token is configured (Settings → GitHub)',
      secrets: [{ name: secretName, state: 'unknown' }],
    };
  }

  const github = await deps.github();
  let access: RepoAccess | null = null;
  let readable: CiCheckState = 'unknown';
  try {
    access = await github.getRepoAccess(repoRef(repo));
    readable = 'ok';
  } catch (e) {
    readable = (e as { status?: number })?.status === 404 ? 'missing' : 'unknown';
  }
  const write: CiCheckState = access ? (access.permissions.push ? 'ok' : 'missing') : 'unknown';
  const checks: CiPreflight['checks'] = {
    pat_present: 'ok',
    repo_readable: readable,
    branch_write: write,
    workflow_write: write,
    pr_create: write,
    actions_read: 'unknown',
  };
  const canOpenPr = readable === 'ok' && write === 'ok';

  let branch: CiPreflight['branch'] = null;
  if (access) {
    try {
      const head = await github.getBranchHead(repoRef(repo), CI_BRANCH);
      const open = head ? await github.findOpenPr(repoRef(repo), CI_BRANCH) : null;
      branch = { exists: head !== null, head_sha: head, open_pr_number: open?.number ?? null };
    } catch {
      branch = null;
    }
  }

  return {
    repo,
    default_branch: access?.default_branch ?? null,
    error_code: null,
    checks,
    can_open_pr: canOpenPr,
    blocked_reason: canOpenPr ? null : readable !== 'ok' ? 'The repository is not readable with the configured token' : 'The token cannot push branches or open pull requests',
    secrets: [{ name: secretName, state: await secretState(deps, repo, secretName, access) }],
    existing_installation,
    branch,
  };
}
