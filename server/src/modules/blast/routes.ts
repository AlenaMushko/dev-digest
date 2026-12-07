import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { BlastRadius } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { BlastRepository } from './repository.js';
import { BlastService } from './service.js';

const Params = z.object({ id: z.string().uuid(), number: z.coerce.number().int().positive() });

/**
 * Blast Radius — transport only.
 *   GET /repos/:id/pulls/:number/blast-radius → symbols in the PR's changed files,
 *   their callers, affected endpoints/crons, plus index provenance and degraded/reason.
 *   Local data only (no GitHub sync): the single source for the UI and the MCP tool.
 */
export default async function blastRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const service = new BlastService({
    prs: new BlastRepository(container.db),
    intel: { getBlastRadius: (repoId, files, opts) => container.repoIntel.getBlastRadius(repoId, files, opts) },
  });

  app.get(
    '/repos/:id/pulls/:number/blast-radius',
    { schema: { params: Params, response: { 200: BlastRadius } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.get(workspaceId, req.params.id, req.params.number);
    },
  );
}
