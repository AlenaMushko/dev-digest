/** Turn the caller's flat args (repo "owner/name" or repo_id, PR number, agent id|name) into API entities. */
import type { Agent, CallOptions, DevDigestApi, Pull, Repo } from '../api/types.js';
import { ToolError } from './errors.js';

const REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_PREVIEW = 8;

/** Form-based clients (Inspector) send "" or " " for an untouched optional field: treat it as not set. */
export const blankToUndefined = (v: string | undefined): string | undefined => (v === undefined || v.trim() === '' ? undefined : v.trim());

function preview(items: string[]): string {
  const shown = items.slice(0, LIST_PREVIEW).join(', ');
  return items.length > LIST_PREVIEW ? `${shown}, … (${items.length} total)` : shown;
}

/** `repo` (owner/name) XOR `repo_id` (DevDigest UUID); blanks count as not set. */
export async function resolveRepoRef(
  api: DevDigestApi,
  args: { repo?: string | undefined; repo_id?: string | undefined },
  opts?: CallOptions,
): Promise<Repo> {
  const repo = blankToUndefined(args.repo);
  const repoId = blankToUndefined(args.repo_id);
  if (repo !== undefined && repoId !== undefined) {
    throw new ToolError({
      code: 'invalid_argument',
      message: 'Pass either repo or repo_id, not both.',
      next: 'keep one: repo as "owner/name" or repo_id as the DevDigest repository id',
    });
  }
  if (repo === undefined && repoId === undefined) {
    throw new ToolError({
      code: 'invalid_argument',
      message: 'One of repo or repo_id is required.',
      next: 'pass repo as "owner/name" (e.g. acme/payments-api) or repo_id as the DevDigest repository id',
    });
  }
  if (repo !== undefined) return resolveRepo(api, repo, opts);
  const repos = await api.listRepos(opts);
  const hit = repos.find((r) => r.id === repoId);
  if (!hit) {
    throw new ToolError({
      code: 'repo_not_found',
      message: `No DevDigest repository has id ${JSON.stringify(repoId)}.`,
      next: repos.length
        ? `use repo_id of one of: ${preview(repos.map((r) => `${r.full_name} (${r.id})`))}; or pass repo as owner/name`
        : 'add the repository in the DevDigest UI first',
    });
  }
  return hit;
}

export async function resolveRepo(api: DevDigestApi, repo: string, opts?: CallOptions): Promise<Repo> {
  if (!REPO_RE.test(repo)) {
    throw new ToolError({
      code: 'invalid_argument',
      message: `repo must be "owner/name", got ${JSON.stringify(repo)}.`,
      next: UUID_RE.test(repo)
        ? 'that looks like a DevDigest repository id: pass it as repo_id (and drop repo)'
        : 'pass the repository as owner/name, e.g. acme/payments-api',
    });
  }
  const repos = await api.listRepos(opts);
  const wanted = repo.toLowerCase();
  const hit = repos.find((r) => r.full_name.toLowerCase() === wanted);
  if (!hit) {
    throw new ToolError({
      code: 'repo_not_found',
      message: `Repository ${repo} is not in DevDigest.`,
      next: repos.length
        ? `use one of: ${preview(repos.map((r) => r.full_name))}; or add the repository in the DevDigest UI`
        : 'add the repository in the DevDigest UI first',
    });
  }
  return hit;
}

/**
 * Looks the PR up through `listPulls`, which may sync from GitHub and upsert into the DB
 * (so tools using it are not strictly read-only).
 */
export async function resolvePull(api: DevDigestApi, repo: Repo, pr: number, opts?: CallOptions): Promise<Pull> {
  const pulls = await api.listPulls(repo.id, opts);
  const hit = pulls.find((p) => p.number === pr);
  if (!hit) {
    throw new ToolError({
      code: 'pr_not_found',
      message: `PR #${pr} was not found in ${repo.full_name}.`,
      next: pulls.length
        ? `known PR numbers: ${preview(pulls.map((p) => `#${p.number}`))}`
        : 'the repository has no synced PRs; open it in the DevDigest UI to sync them',
    });
  }
  return hit;
}

/**
 * Exact id wins. A name matches only when exactly one agent has it (case-insensitive);
 * several matches are never auto-picked.
 */
export async function resolveAgent(api: DevDigestApi, ref: string, opts?: CallOptions): Promise<Agent> {
  const agents = await api.listAgents(opts);
  const byId = agents.find((a) => a.id === ref);
  if (byId) return byId;
  const wanted = ref.trim().toLowerCase();
  const byName = agents.filter((a) => a.name.toLowerCase() === wanted);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new ToolError({
      code: 'agent_ambiguous',
      message: `${byName.length} agents are named ${JSON.stringify(ref)}.`,
      next: `pass the agent id instead: ${byName.map((a) => `${a.id} (${a.name})`).join(', ')}`,
    });
  }
  throw new ToolError({
    code: 'agent_not_found',
    message: `No agent with id or name ${JSON.stringify(ref)}.`,
    next: 'call list_agents for valid ids',
  });
}
