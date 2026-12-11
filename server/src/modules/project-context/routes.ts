import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ContextAttachmentList,
  ContextFileQuery,
  ContextRepoQuery,
  ContextUsage,
  SaveContextDocumentInput,
  SetContextAttachmentsInput,
  SpecFile,
} from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';

/**
 * Project Context (F002), all workspace-scoped:
 *   GET /repos/:id/context              → SpecFile[] (no content)
 *   GET /repos/:id/context/file?path=   → SpecFile (with content)
 *   PUT /repos/:id/context/file         → SpecFile (save one document; expected_hash guards conflicts)
 *   GET /repos/:id/context/usage?path=  → ContextUsage
 *   GET|PUT /agents/:id/context         → ContextAttachmentList
 *   GET|PUT /skills/:id/context         → ContextAttachmentList
 */
export default async function projectContextRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const service = () => app.container.projectContext;

  app.get(
    '/repos/:id/context',
    { schema: { params: IdParams, response: { 200: z.array(SpecFile) } } },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().listDocuments(workspaceId, req.params.id);
    },
  );

  app.get(
    '/repos/:id/context/file',
    { schema: { params: IdParams, querystring: ContextFileQuery, response: { 200: SpecFile } } },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().getDocument(workspaceId, req.params.id, req.query.path);
    },
  );

  app.put(
    '/repos/:id/context/file',
    { schema: { params: IdParams, body: SaveContextDocumentInput, response: { 200: SpecFile } } },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().saveDocument(workspaceId, req.params.id, req.body, req.log);
    },
  );

  app.get(
    '/repos/:id/context/usage',
    { schema: { params: IdParams, querystring: ContextFileQuery, response: { 200: ContextUsage } } },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().usage(workspaceId, req.params.id, req.query.path);
    },
  );

  app.get(
    '/agents/:id/context',
    {
      schema: { params: IdParams, querystring: ContextRepoQuery, response: { 200: ContextAttachmentList } },
    },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().getAgentContext(workspaceId, req.params.id, req.query.repo_id);
    },
  );

  app.put(
    '/agents/:id/context',
    {
      schema: { params: IdParams, body: SetContextAttachmentsInput, response: { 200: ContextAttachmentList } },
    },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().setAgentContext(workspaceId, req.params.id, req.body);
    },
  );

  app.get(
    '/skills/:id/context',
    {
      schema: { params: IdParams, querystring: ContextRepoQuery, response: { 200: ContextAttachmentList } },
    },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().getSkillContext(workspaceId, req.params.id, req.query.repo_id);
    },
  );

  app.put(
    '/skills/:id/context',
    {
      schema: { params: IdParams, body: SetContextAttachmentsInput, response: { 200: ContextAttachmentList } },
    },
    async (req) => {
      const { workspaceId } = await getContext(app.container, req);
      return service().setSkillContext(workspaceId, req.params.id, req.body);
    },
  );
}
