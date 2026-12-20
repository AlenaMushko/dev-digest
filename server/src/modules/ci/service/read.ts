import type { AgentCiOverview, CiInstallation, CiRun } from '@devdigest/shared';
import { ValidationError } from '../../../platform/errors.js';
import type { CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import { toInstallation, type InstallationRow } from '../repository/installations.repo.js';
import type { CiAgentRow } from '../repository/prompt-skills.repo.js';
import { isGeneratedWorkflow, snapshotFor, storedOptions, stores } from './common.js';
import { evaluateInstallationStatus } from './status.js';

/**
 * Fingerprint of the agent's CURRENT export with the installation's stored options and workflow
 * text (a generated workflow is regenerated so a changed gate is noticed; an edited one is kept).
 */
export async function currentFingerprint(deps: CiDeps, agent: CiAgentRow, inst: InstallationRow): Promise<string> {
  const o = storedOptions(inst);
  const keep = inst.workflowYaml != null && !isGeneratedWorkflow(agent, o, inst.workflowYaml);
  const snap = await snapshotFor(deps, agent, { ...o, workflow_yaml: keep ? inst.workflowYaml : null });
  return snap.fingerprint;
}

/**
 * Re-evaluates the stored status against the agent's current export. Only `active` / `outdated`
 * can flip between each other on read (the base branch was last observed at `applied`); every
 * other status is set by exports and syncs.
 */
export async function reevaluate(deps: CiDeps, agent: CiAgentRow, inst: InstallationRow): Promise<InstallationRow['status']> {
  if (inst.status !== 'active' && inst.status !== 'outdated') return inst.status;
  const current = await currentFingerprint(deps, agent, inst);
  return evaluateInstallationStatus({
    current: inst.status,
    replaced: false,
    remoteOperationFailed: false,
    baseFingerprint: inst.appliedFingerprint,
    exportedFingerprint: inst.exportedFingerprint,
    appliedFingerprint: inst.appliedFingerprint,
    currentFingerprint: current,
    openPr: false,
    zipOnly: false,
  });
}

export async function getAgentCiOverview(
  deps: CiDeps,
  input: { workspaceId: string; agentId: string },
): Promise<AgentCiOverview> {
  const { catalog, installs, runs } = stores(deps);
  const agent = await catalog.agent(input.workspaceId, input.agentId);
  if (!agent) throw new CiError('agent_not_found', 'agent_not_found');
  const rows = await installs.listLiveForAgent(input.workspaceId, input.agentId);
  const last = await installs.lastRuns(rows.map((r) => r.id));
  const installations: CiInstallation[] = [];
  for (const r of rows) {
    const status = await reevaluate(deps, agent, r);
    installations.push(toInstallation({ ...r, status }, last.get(r.id)));
  }
  return { installations, runs: await runs.listForAgent(input.workspaceId, input.agentId) };
}

function parseCursor(before: string | null): { ranAt: Date; id: string } | null {
  if (before === null) return null;
  const at = before.lastIndexOf('|');
  const ranAt = new Date(before.slice(0, at));
  const id = before.slice(at + 1);
  if (at <= 0 || Number.isNaN(ranAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new ValidationError('before must be "<ran_at>|<id>"');
  }
  return { ranAt, id };
}

/** Newest first, 50 per page, keyset cursor `before=<ran_at>|<id>` (D8). */
export async function listCiRuns(
  deps: CiDeps,
  input: { workspaceId: string; before: string | null },
): Promise<CiRun[]> {
  return stores(deps).runs.list(input.workspaceId, parseCursor(input.before));
}

