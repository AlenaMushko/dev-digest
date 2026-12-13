import type { LLMProvider, Provider } from '@devdigest/shared';
import type { Container } from '../../platform/container.js';
import { executeRun } from './executor.js';
import { EvalRepository } from './repository.js';
import { EvalService } from './service.js';
import type { EvalAgentReader, RunExecutor } from './ports.js';

type Log = { info: (f: Record<string, unknown>, m: string) => void; warn: (f: Record<string, unknown>, m: string) => void };

/**
 * Module composition root. Agents and prompt skills are read through the
 * container's repositories (`loadPromptSkills` is the same call the review
 * executor makes), never through another module's internals.
 */
export function createEvalService(container: Container, log?: Log): EvalService {
  const repo = new EvalRepository(container.db, log);
  const clock = () => new Date();

  const agents: EvalAgentReader = {
    async getAgent(workspaceId, agentId) {
      const a = await container.agentsRepo.getById(workspaceId, agentId);
      if (!a) return null;
      return {
        id: a.id,
        name: a.name,
        version: a.version,
        provider: a.provider,
        model: a.model,
        system_prompt: a.systemPrompt,
        output_schema: a.outputSchema ?? null,
        strategy: a.strategy,
      };
    },
    loadPromptSkills: (agentId) => container.reviewRepo.loadPromptSkills(agentId),
  };

  // The in-process run owns its own error boundary: `void executor.run()` must never reject.
  const executor: RunExecutor = {
    async run(runId) {
      try {
        await executeRun(
          {
            repo,
            llm: { resolve: (cfg): Promise<LLMProvider> => container.llm(cfg.provider as Provider) },
            clock,
            ...(log ? { log: (f, m) => log.info(f, m) } : {}),
          },
          runId,
        );
      } catch (err) {
        log?.warn({ runId, err: (err as Error).message }, 'eval run crashed');
      }
    },
  };

  return new EvalService({
    cases: repo,
    caseListing: repo,
    runs: repo,
    reads: repo,
    agents,
    findings: repo,
    executor,
    clock,
  });
}
