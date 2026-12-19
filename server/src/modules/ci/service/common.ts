import { createHash } from 'node:crypto';
import type { CiExportInput, CiFile, RepoRef } from '@devdigest/shared';
import type { CiAgentRequest, CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import { providerSecretName } from '../provider.js';
import { CiCatalogRepository, type CiAgentRow } from '../repository/prompt-skills.repo.js';
import { CiInstallationsRepository, type InstallationRow } from '../repository/installations.repo.js';
import { CiRunsRepository } from '../repository/runs.repo.js';
import { getRunnerBundle } from '../runner/bundle.js';
import { fingerprintFiles } from '../runner/fingerprint.js';
import { buildSnapshot, manifestPath, sanitizeAgentSlug, skillPath } from './snapshot.js';
import { generateWorkflow, WORKFLOW_FORMAT_VERSION } from './workflow.js';

export const CI_BRANCH = 'devdigest/ci';
export const PR_TITLE = 'Add DevDigest CI review';

export const stores = (deps: CiDeps) => ({
  catalog: new CiCatalogRepository(deps.db),
  installs: new CiInstallationsRepository(deps.db),
  runs: new CiRunsRepository(deps.db),
});

export const sha256Hex = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
export const utf8 = (s: string) => new TextEncoder().encode(s);

export function repoRef(fullName: string): RepoRef {
  const [owner, name] = fullName.split('/');
  if (!owner || !name) throw new CiError('repo_not_in_workspace', `repo_not_in_workspace: ${fullName}`);
  return { owner, name };
}

/**
 * Guard order shared by every route (spec R2): the agent, then the repository against the
 * caller's workspace (404, before any GitHub call), then the provider gate (422, before a
 * snapshot or any GitHub call).
 */
export async function guardRequest(
  deps: CiDeps,
  req: CiAgentRequest,
  opts: { providerGate: boolean } = { providerGate: true },
): Promise<{ agent: CiAgentRow }> {
  const { catalog } = stores(deps);
  const agent = await catalog.agent(req.workspaceId, req.agentId);
  if (!agent) throw new CiError('agent_not_found', 'agent_not_found');
  if (!(await catalog.repoInWorkspace(req.workspaceId, req.body.repo))) {
    throw new CiError('repo_not_in_workspace', `repo_not_in_workspace: ${req.body.repo}`);
  }
  if (opts.providerGate && !providerSecretName(agent.provider)) {
    throw new CiError('provider_unsupported', `provider_unsupported: ${agent.provider}`);
  }
  return { agent };
}

export interface OptionsForWorkflow {
  triggers: string[];
  post_as: CiExportInput['post_as'];
}

/** The workflow text the generator produces for an agent and options. */
export const generatedWorkflow = (agent: CiAgentRow, o: OptionsForWorkflow): string =>
  generateWorkflow({
    agentSlug: sanitizeAgentSlug(agent.name),
    provider: agent.provider,
    triggers: o.triggers,
    postAs: o.post_as,
    ciFailOn: agent.ciFailOn,
  });

/** True when `text` is exactly what the generator would emit for ANY gate (i.e. not hand-edited). */
export function isGeneratedWorkflow(agent: CiAgentRow, o: OptionsForWorkflow, text: string): boolean {
  return (['never', 'critical', 'warning', 'any'] as const).some(
    (ciFailOn) => generatedWorkflow({ ...agent, ciFailOn }, o) === text,
  );
}

export interface AgentSnapshot {
  files: CiFile[];
  fingerprint: string;
  workflow: string;
  skillNames: string[];
  /** Fingerprint over the manifest and skill files (artifact attribution, D5). */
  configFingerprint: string;
}

/** Builds the validated export snapshot for an agent from the DB (never touches GitHub). */
export async function snapshotFor(
  deps: CiDeps,
  agent: CiAgentRow,
  options: OptionsForWorkflow & { workflow_yaml?: string | null },
): Promise<AgentSnapshot> {
  const { catalog } = stores(deps);
  const skills = await catalog.promptSkills(agent.id);
  const workflow = options.workflow_yaml ?? generatedWorkflow(agent, options);
  const built = buildSnapshot({
    agent: {
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      system_prompt: agent.systemPrompt,
      skills: skills.map((s) => s.name),
      strategy: agent.strategy,
      ci_fail_on: agent.ciFailOn,
    },
    skills: skills.map((s) => ({ slug: s.name, body: s.body })),
    workflow,
    runnerBundle: await getRunnerBundle(),
  });
  const slug = sanitizeAgentSlug(agent.name);
  const configPaths = new Set([manifestPath(slug), ...skills.map((s) => skillPath(s.name))]);
  return {
    files: built.files,
    fingerprint: built.fingerprint,
    workflow,
    skillNames: skills.map((s) => s.name),
    configFingerprint: fingerprintFiles(
      built.files.filter((f) => configPaths.has(f.path)).map((f) => ({ path: f.path, bytes: utf8(f.contents) })),
    ),
  };
}

/** Ownership record: path → SHA-256 of every file of an export (AC-106). */
export const ownershipRecord = (files: CiFile[]): Record<string, string> =>
  Object.fromEntries(files.map((f) => [f.path, sha256Hex(f.contents)]));

export const formatVersionOf = (workflow: string): number => {
  const m = workflow.split('\n', 1)[0]?.match(/devdigest-workflow-format:\s*(\d+)/);
  return m ? Number(m[1]) : WORKFLOW_FORMAT_VERSION;
};

/** Recorded paths absent from the new snapshot (R3 "obsolete set"). */
export const storedOptions = (inst: InstallationRow): OptionsForWorkflow & { target: string } => ({
  triggers: inst.options?.triggers ?? ['opened', 'synchronize', 'reopened'],
  post_as: (inst.options?.post_as as CiExportInput['post_as']) ?? 'github_review',
  target: inst.options?.target ?? 'gha',
});

/** Maps a GitHub HTTP failure to the stable CI error code and the permission that is missing. */
export function githubFailure(e: unknown): CiError {
  if (e instanceof CiError) return e;
  const status = (e as { status?: number })?.status;
  const msg = e instanceof Error ? e.message : String(e);
  switch (status) {
    case 401:
      return new CiError('github_unauthorized', 'GitHub rejected the token (401): check the GitHub token in Settings.');
    case 403:
      return new CiError('github_forbidden', 'GitHub refused the write (403): the token needs Contents, Workflows and Pull requests write access.');
    case 404:
      return new CiError('github_not_found', 'GitHub could not find the repository or branch (404), or the token cannot see it.');
    case 409:
      return new CiError('branch_moved', 'GitHub reported a conflict (409): the branch changed while exporting.');
    case 422:
      return new CiError('github_rejected', `GitHub rejected the request (422): ${msg}`);
    default:
      return new CiError('github_rejected', `GitHub request failed: ${msg}`);
  }
}

/** In-process per-key lock (spec: in-process locks). */
const held = new Set<string>();
export async function withLock<T>(key: string, busy: () => Error, fn: () => Promise<T>): Promise<T> {
  if (held.has(key)) throw busy();
  held.add(key);
  try {
    return await fn();
  } finally {
    held.delete(key);
  }
}
