import type { CiUpdateResult } from '@devdigest/shared';
import type { CiDeps } from '../deps.js';
import { CiError } from '../errors.js';
import { providerSecretName } from '../provider.js';
import { guardRequest, isGeneratedWorkflow, storedOptions, stores } from './common.js';
import { exportViaPr } from './export.js';

/**
 * `POST /agents/:id/ci/update`: re-exports every non-replaced installation with its stored
 * options. A stored workflow that is exactly generator output is regenerated (so a changed gate
 * reaches the upload step); a hand-edited one is kept verbatim. One failing repository never
 * stops the others (AC-48).
 */
export async function updateAgentInstallations(
  deps: CiDeps,
  input: { workspaceId: string; agentId: string },
): Promise<CiUpdateResult> {
  const { installs, catalog } = stores(deps);
  const owner = await catalog.agent(input.workspaceId, input.agentId);
  if (!owner) throw new CiError('agent_not_found', 'agent_not_found');
  if (!providerSecretName(owner.provider)) throw new CiError('provider_unsupported', `provider_unsupported: ${owner.provider}`);
  const live = await installs.listLiveForAgent(input.workspaceId, input.agentId);
  const results: CiUpdateResult['results'] = [];
  for (const inst of live) {
    const o = storedOptions(inst);
    try {
      const { agent } = await guardRequest(deps, {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        body: { repo: inst.repo, target: 'gha', action: 'open_pr', post_as: o.post_as, triggers: o.triggers, base: inst.baseBranch ?? 'main', workflow_yaml: null, expected_fingerprint: null, confirm_replace: false, confirm_branch_reuse: false },
      });
      const keepStored = inst.workflowYaml != null && !isGeneratedWorkflow(agent, o, inst.workflowYaml);
      const out = await exportViaPr(deps, {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        body: { repo: inst.repo, target: 'gha', action: 'open_pr', post_as: o.post_as, triggers: o.triggers, base: inst.baseBranch ?? 'main', workflow_yaml: keepStored ? inst.workflowYaml : null, expected_fingerprint: null, confirm_replace: false, confirm_branch_reuse: false },
      });
      results.push({ installation_id: inst.id, repo: inst.repo, ok: true, status: out.installation.status, pr_url: out.pr_url, error_code: null, message: null });
    } catch (e) {
      const err = e instanceof CiError ? e : null;
      results.push({ installation_id: inst.id, repo: inst.repo, ok: false, status: inst.status ?? null, pr_url: null, error_code: err?.code ?? 'update_failed', message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { results, updated: results.filter((r) => r.ok).length, total: results.length };
}
