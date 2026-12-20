import { zipSync, type Zippable } from 'fflate';
import type { CiInstallation } from '@devdigest/shared';
import type { CiAgentRequest, CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import { toInstallation } from '../repository/installations.repo.js';
import { CI_BRANCH, formatVersionOf, guardRequest, ownershipRecord, snapshotFor, stores, utf8 } from './common.js';
import { computeObsoleteSet } from './ownership.js';
import { sanitizeAgentSlug } from './snapshot.js';
import { validateWorkflow } from './validate-workflow.js';

/** Fixed timestamp so the same snapshot yields byte-identical archives (NFR-5). */
const ZIP_MTIME = new Date('2020-01-01T00:00:00Z');

/**
 * `POST /agents/:id/export-ci/zip`: the same validated snapshot a PR install commits, built in
 * memory (never written to disk). Deletes nothing: recorded paths missing from the new
 * snapshot are only reported (AC-106). Stores the installation as `manual` (AC-42).
 */
export async function exportZip(
  deps: CiDeps,
  req: CiAgentRequest,
): Promise<{ bytes: Uint8Array; installation: CiInstallation; obsoletePaths: string[] }> {
  const { body, workspaceId } = req;
  const { agent } = await guardRequest(deps, req);
  if (body.workflow_yaml != null) {
    const v = validateWorkflow(body.workflow_yaml);
    if (!v.ok) throw new CiError('workflow_invalid', `workflow_invalid: ${v.reason}`);
  }
  const snap = await snapshotFor(deps, agent, body);
  if (body.expected_fingerprint !== null && body.expected_fingerprint !== snap.fingerprint) {
    throw new CiError('snapshot_stale', 'snapshot_stale: the agent changed since the preview');
  }
  const { installs } = stores(deps);
  const existing = await installs.activeForRepo(workspaceId, body.repo);
  const own = existing && existing.agentId === agent.id ? existing : null;
  if (existing && !own && !body.confirm_replace) {
    throw new CiError('installation_exists', 'installation_exists: another agent already runs on this repository');
  }

  const obsoletePaths = computeObsoleteSet(own?.exportedFiles ?? {}, snap.files.map((f) => f.path));
  const files: Zippable = Object.fromEntries(snap.files.map((f) => [f.path, [utf8(f.contents), { mtime: ZIP_MTIME, level: 6 }]]));
  const bytes = zipSync(files);

  const values = {
    workspaceId,
    agentId: agent.id,
    repo: body.repo,
    targetType: body.target,
    baseBranch: body.base,
    branch: CI_BRANCH,
    options: { triggers: body.triggers, post_as: body.post_as, target: body.target },
    workflowYaml: snap.workflow,
    agentVersion: agent.version,
    agentSlug: sanitizeAgentSlug(agent.name),
    workflowFormatVersion: formatVersionOf(snap.workflow),
    exportedFingerprint: snap.fingerprint,
    configFingerprint: snap.configFingerprint,
  };
  let row;
  if (own) {
    // The old files stay in the repository until the user removes them, so they stay recorded.
    await installs.update(own.id, { ...values, exportedFiles: { ...(own.exportedFiles ?? {}), ...ownershipRecord(snap.files) }, status: own.status === 'error' ? 'manual' : own.status });
    row = (await installs.byId(workspaceId, own.id))!;
  } else {
    row = await installs.installReplacing(existing?.id ?? null, { ...values, status: 'manual', exportedFiles: ownershipRecord(snap.files) });
  }
  return { bytes, installation: toInstallation(row, undefined), obsoletePaths };
}
