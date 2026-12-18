import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { IdParams } from '../_shared/schemas.js';

/**
 * multi-agent module (stub, real handlers in T13).
 *   POST /pulls/:id/multi-agent-run   -> launch
 *   GET  /multi-agent-runs/:id        -> one run
 *   GET  /pulls/:id/multi-agent-runs  -> history for a PR
 *   GET  /agents/run-estimates        -> estimates from comparable history
 */
export default async function multiAgentRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  app.post('/pulls/:id/multi-agent-run', { schema: { params: IdParams } }, async () => {
    throw new Error('NOT_IMPLEMENTED');
  });
  app.get('/multi-agent-runs/:id', { schema: { params: IdParams } }, async () => {
    throw new Error('NOT_IMPLEMENTED');
  });
  app.get('/pulls/:id/multi-agent-runs', { schema: { params: IdParams } }, async () => {
    throw new Error('NOT_IMPLEMENTED');
  });
  app.get('/agents/run-estimates', async () => {
    throw new Error('NOT_IMPLEMENTED');
  });
}
