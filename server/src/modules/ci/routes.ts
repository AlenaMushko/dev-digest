import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CiExportInput } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import type { CiDeps } from './deps.js';
import { runPreflight } from './service/preflight.js';
import { previewExport } from './service/preview.js';
import { exportViaPr } from './service/export.js';
import { exportZip } from './service/zip.js';
import { updateAgentInstallations } from './service/update.js';
import { getAgentCiOverview, listCiRuns } from './service/read.js';
import { getSyncStatus, startSync } from './service/sync.js';

const RunsQuery = z.object({ before: z.string().min(1).optional() });

/**
 * Export to CI — transport only (spec R2). Composition root of the module: the only
 * place that builds the ports the services receive.
 *   POST /agents/:id/ci/preflight        → CiPreflight
 *   POST /agents/:id/export-ci/preview   → CiExportPreview
 *   POST /agents/:id/export-ci           → CiExport (PR install)
 *   POST /agents/:id/export-ci/zip       → application/zip
 *   POST /agents/:id/ci/update           → CiUpdateResult
 *   GET  /agents/:id/ci                  → AgentCiOverview
 *   POST /ci/sync, GET /ci/sync          → CiSyncStatus
 *   GET  /ci/runs?before=<ran_at>|<id>   → CiRun[] (50 per page)
 */
export default async function ciRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const deps: CiDeps = {
    db: container.db,
    github: () => container.github(),
    secrets: container.secrets,
    log: (line, fields) => app.log.info(fields ?? {}, line),
  };

  app.post(
    '/agents/:id/ci/preflight',
    { schema: { params: IdParams, body: CiExportInput } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return runPreflight(deps, { workspaceId, agentId: req.params.id, body: req.body });
    },
  );

  app.post(
    '/agents/:id/export-ci/preview',
    { schema: { params: IdParams, body: CiExportInput } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return previewExport(deps, { workspaceId, agentId: req.params.id, body: req.body });
    },
  );

  app.post(
    '/agents/:id/export-ci',
    { schema: { params: IdParams, body: CiExportInput } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return exportViaPr(deps, { workspaceId, agentId: req.params.id, body: req.body });
    },
  );

  app.post(
    '/agents/:id/export-ci/zip',
    { schema: { params: IdParams, body: CiExportInput } },
    async (req, reply) => {
      const { workspaceId } = await getContext(container, req);
      const { bytes, obsoletePaths } = await exportZip(deps, {
        workspaceId,
        agentId: req.params.id,
        body: req.body,
      });
      reply
        .header('x-devdigest-obsolete-paths', JSON.stringify(obsoletePaths))
        .header('content-type', 'application/zip')
        .header('content-disposition', 'attachment; filename="devdigest-ci.zip"');
      return Buffer.from(bytes);
    },
  );

  app.post('/agents/:id/ci/update', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return updateAgentInstallations(deps, { workspaceId, agentId: req.params.id });
  });

  app.get('/agents/:id/ci', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return getAgentCiOverview(deps, { workspaceId, agentId: req.params.id });
  });

  app.post('/ci/sync', async (req) => {
    const { workspaceId } = await getContext(container, req);
    return startSync(deps, workspaceId);
  });

  app.get('/ci/sync', async (req) => {
    const { workspaceId } = await getContext(container, req);
    return getSyncStatus(deps, workspaceId);
  });

  app.get('/ci/runs', { schema: { querystring: RunsQuery } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return listCiRuns(deps, { workspaceId, before: req.query.before ?? null });
  });
}
