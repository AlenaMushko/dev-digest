/** Turn the caller's flat args (repo "owner/name", PR number, agent id|name) into API entities. */
import type { Agent, CallOptions, DevDigestApi, Pull, Repo } from '../api/types.js';
import { ToolError } from './errors.js';

const REPO_RE = /^[^/\s]+\/[^/\s]+$/;
const LIST_PREVIEW = 8;

function preview(items: string[]): string {
  const shown = items.slice(0, LIST_PREVIEW).join(', ');
  return items.length > LIST_PREVIEW ? `${shown}, … (${items.length} total)` : shown;
}

export async function resolveRepo(api: DevDigestApi, repo: string, opts?: CallOptions): Promise<Repo> {
  if (!REPO_RE.test(repo)) {
    throw new ToolError({
      code: 'invalid_argument',
      message: `repo must be "owner/name", got ${JSON.stringify(repo)}.`,
      next: 'pass the repository as owner/name, e.g. acme/payments-api',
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
