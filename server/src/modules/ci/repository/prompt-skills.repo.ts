import { and, asc, eq } from 'drizzle-orm';
import { effectiveSkillSafety, isSkillFlagged } from '@devdigest/reviewer-core';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';

export interface CiAgentRow {
  id: string;
  workspaceId: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'openrouter';
  model: string;
  systemPrompt: string;
  strategy: 'single-pass' | 'map-reduce' | 'auto';
  ciFailOn: 'never' | 'critical' | 'warning' | 'any';
  version: number;
}

/**
 * Read-only queries the Export-to-CI services need from the agents, skills and repos tables.
 * `promptSkills` is a ci-local twin of the reviews module's `loadPromptSkills` (D3): same
 * filter (enabled, not injection-flagged) and order (link order, then skill id); a parity
 * test guards that the two never drift.
 */
export class CiCatalogRepository {
  constructor(private readonly db: Db) {}

  async agent(workspaceId: string, agentId: string): Promise<CiAgentRow | null> {
    const [a] = await this.db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.id, agentId), eq(t.agents.workspaceId, workspaceId)));
    return a ?? null;
  }

  async repoInWorkspace(workspaceId: string, fullName: string): Promise<boolean> {
    const [r] = await this.db
      .select({ id: t.repos.id })
      .from(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.fullName, fullName)));
    return Boolean(r);
  }

  async promptSkills(agentId: string): Promise<{ name: string; body: string }[]> {
    const rows = await this.db
      .select({
        name: t.skills.name,
        body: t.skills.body,
        safety: t.skills.safety,
        updatedAt: t.skills.updatedAt,
      })
      .from(t.agentSkills)
      .innerJoin(t.skills, eq(t.agentSkills.skillId, t.skills.id))
      .where(and(eq(t.agentSkills.agentId, agentId), eq(t.skills.enabled, true)))
      .orderBy(asc(t.agentSkills.order), asc(t.agentSkills.skillId));
    return rows
      .filter((r) => !isSkillFlagged(effectiveSkillSafety(r.safety, r.body, r.updatedAt.toISOString())))
      .map(({ name, body }) => ({ name, body }));
  }
}
