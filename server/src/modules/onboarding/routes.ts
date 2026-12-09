import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { OnboardingGenerateAccepted } from '@devdigest/shared';
import { estimateCost } from '../../adapters/index.js';
import { readContainedText } from '../../platform/contained-read.js';
import { loadPromptTemplate } from '../../platform/prompts.js';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { pickAvailableLLM, resolveFeatureModel } from '../settings/feature-models.js';
import { MAX_FILE_BYTES, ONBOARDING_JOB_KIND } from './constants.js';
import { GenerationRunner } from './generate.js';
import { OnboardingRepository } from './repository.js';
import { createOnboardingService } from './service.js';

/**
 *   GET  /repos/:id/onboarding → OnboardingState (404 foreign / unknown repo)
 *   POST /repos/:id/onboarding → 202 {generation_id, status}; 422 not cloned,
 *                                429 cooldown, 503 enqueue failed
 * Registers the generation job handler at module load (like repo-intel).
 */
export default async function onboardingRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;

  const runner = new GenerationRunner({
    store: new OnboardingRepository(container.db),
    intel: container.repoIntel,
    manifests: { read: (root, rel) => readContainedText(root, rel, { maxBytes: MAX_FILE_BYTES }) },
    head: container.git,
    model: {
      resolve: async (workspaceId) => {
        const chosen = await resolveFeatureModel(container, workspaceId, 'onboarding');
        const { llm, choice } = await pickAvailableLLM(chosen, (p) => container.llm(p));
        return { llm, model: choice.model };
      },
    },
    tokens: container.tokenizer,
    cost: { estimate: estimateCost },
    log: {
      info: (fields, msg) => app.log.info(fields, msg),
      warn: (fields, msg) => app.log.warn(fields, msg),
    },
    clock: { now: () => Date.now() },
    loadSystemPrompt: () => loadPromptTemplate('onboarding.system.md'),
  });
  container.jobs.register(ONBOARDING_JOB_KIND, (p) =>
    runner.run(p as { repoId: string; generationId: string }),
  );

  const service = createOnboardingService(container);

  app.get('/repos/:id/onboarding', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.getState(workspaceId, req.params.id);
  });

  app.post(
    '/repos/:id/onboarding',
    { schema: { params: IdParams, response: { 202: OnboardingGenerateAccepted } } },
    async (req, reply) => {
      const { workspaceId } = await getContext(container, req);
      const accepted = await service.requestGeneration(workspaceId, req.params.id);
      reply.status(202);
      return accepted;
    },
  );
}
