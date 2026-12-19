import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { AgentRunEstimates, MultiAgentRun, MultiAgentRunSummary, RepoMultiAgentRunSummary } from '@devdigest/shared';
import { z } from 'zod';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { createMultiAgentRunService } from './wiring.js';

/**
 * multi-agent module.
 *   POST /pulls/:id/multi-agent-run   -> launch (1-8 agents, optional Idempotency-Key)
 *   GET  /multi-agent-runs/:id        -> one run with columns and groups
 *   GET  /pulls/:id/multi-agent-runs  -> history for a PR, newest first
 *   GET  /repos/:id/multi-agent-runs  -> newest runs across a repo's PRs
 *   GET  /agents/run-estimates        -> estimates from comparable history
 *
 * The launch route declares NO body or header schema on purpose (D1): the
 * service validates both and answers 400 with the spec's error codes, where a
 * route-level schema would answer 422 first.
 */
export default async function multiAgentRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const service = createMultiAgentRunService(container);

  // Tight per-route limit: a launch fans out to up to 8 paid LLM runs.
  app.post(
    '/pulls/:id/multi-agent-run',
    {
      schema: { params: IdParams, response: { 200: MultiAgentRun } },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      const header = req.headers['idempotency-key'];
      const key = Array.isArray(header) ? header[0] : header;
      return service.launch(workspaceId, req.params.id, req.body, key, req.log);
    },
  );

  app.get(
    '/multi-agent-runs/:id',
    { schema: { params: IdParams, response: { 200: MultiAgentRun } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.get(workspaceId, req.params.id);
    },
  );

  app.get(
    '/pulls/:id/multi-agent-runs',
    { schema: { params: IdParams, response: { 200: z.array(MultiAgentRunSummary) } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.listForPull(workspaceId, req.params.id);
    },
  );

  app.get(
    '/repos/:id/multi-agent-runs',
    { schema: { params: IdParams, response: { 200: z.array(RepoMultiAgentRunSummary) } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.listForRepo(workspaceId, req.params.id);
    },
  );

  app.get('/agents/run-estimates', { schema: { response: { 200: AgentRunEstimates } } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.estimates(workspaceId);
  });
}
