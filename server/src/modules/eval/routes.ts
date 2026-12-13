import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseListItem,
  EvalCaseSaved,
  EvalCompare,
  EvalDashboard,
  EvalRunDetail,
  EvalRunStartInput,
  EvalRunStartResponse,
  EvalRunSummary,
} from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { RUN_HISTORY_DEFAULT_LIMIT, RUN_HISTORY_MAX_LIMIT } from './constants.js';
import { createEvalService } from './wiring.js';

const HistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(RUN_HISTORY_MAX_LIMIT).default(RUN_HISTORY_DEFAULT_LIMIT),
  days: z.coerce.number().int().min(1).optional(),
});
const CompareQuery = z.object({ a: z.string().uuid(), b: z.string().uuid() });
const DashboardQuery = z.object({
  agent_id: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).optional(),
});

/**
 *   GET/POST /agents/:id/eval-cases · PUT/DELETE /eval-cases/:id · GET /findings/:id/eval-case-draft
 *   POST/GET /agents/:id/eval-runs · GET /eval-runs/compare · GET /eval-runs/:id · GET /eval/dashboard
 * Every route is workspace-scoped through `getContext`; foreign ids are 404.
 */
export default async function evalRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const service = createEvalService(container, {
    info: (f, m) => app.log.info(f, m),
    warn: (f, m) => app.log.warn(f, m),
  });

  // ---- cases
  app.get(
    '/agents/:id/eval-cases',
    { schema: { params: IdParams, response: { 200: z.array(EvalCaseListItem) } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.listCaseItems(workspaceId, req.params.id);
    },
  );

  app.post(
    '/agents/:id/eval-cases',
    { schema: { params: IdParams, body: EvalCaseInput, response: { 201: EvalCaseSaved } } },
    async (req, reply) => {
      const { workspaceId } = await getContext(container, req);
      const saved = await service.createCase(workspaceId, req.params.id, req.body);
      reply.status(201);
      return saved;
    },
  );

  app.put(
    '/eval-cases/:id',
    { schema: { params: IdParams, body: EvalCaseInput, response: { 200: EvalCaseSaved } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.updateCase(workspaceId, req.params.id, req.body);
    },
  );

  app.delete('/eval-cases/:id', { schema: { params: IdParams } }, async (req, reply) => {
    const { workspaceId } = await getContext(container, req);
    await service.deleteCase(workspaceId, req.params.id);
    reply.status(204);
  });

  app.get(
    '/findings/:id/eval-case-draft',
    { schema: { params: IdParams, response: { 200: EvalCaseDraft } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.draftFromFinding(workspaceId, req.params.id);
    },
  );

  // ---- runs
  app.post(
    '/agents/:id/eval-runs',
    { schema: { params: IdParams, body: EvalRunStartInput.optional(), response: { 202: EvalRunStartResponse } } },
    async (req, reply) => {
      const { workspaceId } = await getContext(container, req);
      const started = await service.startRun(workspaceId, req.params.id, req.body ?? {});
      reply.status(202);
      return started;
    },
  );

  app.get(
    '/agents/:id/eval-runs',
    { schema: { params: IdParams, querystring: HistoryQuery, response: { 200: z.array(EvalRunSummary) } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.listRuns(workspaceId, req.params.id, req.query);
    },
  );

  // Registered before `/eval-runs/:id` so "compare" is never read as an id.
  app.get(
    '/eval-runs/compare',
    { schema: { querystring: CompareQuery, response: { 200: EvalCompare } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.compare(workspaceId, req.query.a, req.query.b);
    },
  );

  app.get(
    '/eval-runs/:id',
    { schema: { params: IdParams, response: { 200: EvalRunDetail } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.getRun(workspaceId, req.params.id);
    },
  );

  app.get(
    '/eval/dashboard',
    { schema: { querystring: DashboardQuery, response: { 200: EvalDashboard } } },
    async (req) => {
      const { workspaceId } = await getContext(container, req);
      return service.dashboard(workspaceId, {
        ...(req.query.agent_id ? { agentId: req.query.agent_id } : {}),
        ...(req.query.days ? { days: req.query.days } : {}),
      });
    },
  );
}
