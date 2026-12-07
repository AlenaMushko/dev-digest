import { z } from 'zod';
import { capText } from '../core/budget.js';
import { ok } from '../core/errors.js';
import { DEFAULTS, ListAgentsOutput } from '../core/schemas.js';
import { guarded, tool } from './types.js';

const DESCRIPTION_CAP = 200;

export const listAgents = tool({
  name: 'list_agents',
  title: 'List reviewer agents',
  description: 'List the configured reviewer agents with their ids. Use it when you need to choose an agent for run_agent_on_pr.',
  inputSchema: {
    include_disabled: z.boolean().optional().describe('Also list disabled agents (default false)'),
  },
  outputSchema: ListAgentsOutput,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: (args, ctx) =>
    guarded(async () => {
      const all = await ctx.api.listAgents(ctx.signal ? { signal: ctx.signal } : undefined);
      const includeDisabled = args.include_disabled ?? DEFAULTS.includeDisabled;
      const shown = includeDisabled ? all : all.filter((a) => a.enabled);
      const agents = shown.map((a) => ({
        id: a.id,
        name: a.name,
        enabled: a.enabled,
        description: a.description ? capText(a.description, DESCRIPTION_CAP).value : null,
        model: a.model ?? null,
        provider: a.provider ?? null,
      }));
      if (agents.length === 0) {
        const next = 'create an agent in DevDigest → Agents';
        return ok({ status: 'ok', agents: [], total: 0, next }, `No agents. Next: ${next}`);
      }
      const lines = agents.map(
        (a) => `- ${a.id} — ${a.name}${a.enabled ? '' : ' (disabled)'}${a.model ? ` [${a.model}]` : ''}${a.description ? `: ${a.description}` : ''}`,
      );
      const next = 'pass an id (or an unambiguous name) as `agent` to run_agent_on_pr or get_findings';
      return ok({ status: 'ok', agents, total: agents.length, next }, `${agents.length} agent(s):\n${lines.join('\n')}\nNext: ${next}`);
    }),
});
