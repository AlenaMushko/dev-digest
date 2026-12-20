import type { CiExportPreview } from '@devdigest/shared';
import type { CiAgentRequest, CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import { formatVersionOf, guardRequest, snapshotFor, stores } from './common.js';
import { computeObsoleteSet } from './ownership.js';
import { validateWorkflow } from './validate-workflow.js';

/** The files an install would write, with the paths a ZIP install would have to delete by hand. */
export async function previewExport(deps: CiDeps, req: CiAgentRequest): Promise<CiExportPreview> {
  const { agent } = await guardRequest(deps, req);
  if (req.body.workflow_yaml != null) {
    const v = validateWorkflow(req.body.workflow_yaml);
    if (!v.ok) throw new CiError('workflow_invalid', `workflow_invalid: ${v.reason}`);
  }
  const snap = await snapshotFor(deps, agent, req.body);
  const own = await stores(deps).installs.activeForRepo(req.workspaceId, req.body.repo);
  const recorded = own && own.agentId === agent.id ? (own.exportedFiles ?? {}) : {};
  return {
    files: snap.files,
    fingerprint: snap.fingerprint,
    workflow_format_version: formatVersionOf(snap.workflow),
    obsolete_paths: computeObsoleteSet(recorded, snap.files.map((f) => f.path)),
  };
}
