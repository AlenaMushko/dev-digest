import { and, asc, eq, inArray } from 'drizzle-orm';
import { effectiveSkillSafety, isSkillFlagged } from '@devdigest/reviewer-core';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import type { ProjectContextRepository } from './ports.js';

/** Drizzle implementation of the project-context port; every query is workspace-scoped. */
export class DrizzleProjectContextRepository implements ProjectContextRepository {
  constructor(private readonly db: Db) {}

  async findRepo(ws: string, repoId: string): Promise<{ id: string; clonePath: string | null } | null> {
    const [row] = await this.db
      .select({ id: t.repos.id, clonePath: t.repos.clonePath })
      .from(t.repos)
      .where(and(eq(t.repos.id, repoId), eq(t.repos.workspaceId, ws)))
      .limit(1);
    return row ?? null;
  }

  async findAgent(ws: string, agentId: string): Promise<{ id: string } | null> {
    const [row] = await this.db
      .select({ id: t.agents.id })
      .from(t.agents)
      .where(and(eq(t.agents.id, agentId), eq(t.agents.workspaceId, ws)))
      .limit(1);
    return row ?? null;
  }

  async findSkill(ws: string, skillId: string): Promise<{ id: string; name: string } | null> {
    const [row] = await this.db
      .select({ id: t.skills.id, name: t.skills.name })
      .from(t.skills)
      .where(and(eq(t.skills.id, skillId), eq(t.skills.workspaceId, ws)))
      .limit(1);
    return row ?? null;
  }

  agentDocs(ws: string, agentId: string, repoId: string): Promise<{ path: string; order: number }[]> {
    return this.db
      .select({ path: t.agentContextDocs.path, order: t.agentContextDocs.order })
      .from(t.agentContextDocs)
      .innerJoin(t.agents, eq(t.agentContextDocs.agentId, t.agents.id))
      .innerJoin(t.repos, eq(t.agentContextDocs.repoId, t.repos.id))
      .where(
        and(
          eq(t.agentContextDocs.agentId, agentId),
          eq(t.agentContextDocs.repoId, repoId),
          eq(t.agents.workspaceId, ws),
          eq(t.repos.workspaceId, ws),
        ),
      )
      .orderBy(asc(t.agentContextDocs.order), asc(t.agentContextDocs.path));
  }

  async skillDocs(
    ws: string,
    skillIds: string[],
    repoId: string,
  ): Promise<{ skillId: string; path: string; order: number }[]> {
    if (skillIds.length === 0) return [];
    return this.db
      .select({
        skillId: t.skillContextDocs.skillId,
        path: t.skillContextDocs.path,
        order: t.skillContextDocs.order,
      })
      .from(t.skillContextDocs)
      .innerJoin(t.skills, eq(t.skillContextDocs.skillId, t.skills.id))
      .innerJoin(t.repos, eq(t.skillContextDocs.repoId, t.repos.id))
      .where(
        and(
          inArray(t.skillContextDocs.skillId, skillIds),
          eq(t.skillContextDocs.repoId, repoId),
          eq(t.skills.workspaceId, ws),
          eq(t.repos.workspaceId, ws),
        ),
      )
      .orderBy(asc(t.skillContextDocs.order), asc(t.skillContextDocs.path));
  }

  /** Same filter and order as `loadPromptSkills` (enabled, not flagged, order then skill id). */
  async promptSkillsOf(ws: string, agentId: string): Promise<{ skillId: string; name: string }[]> {
    const rows = await this.db
      .select({
        skillId: t.skills.id,
        name: t.skills.name,
        body: t.skills.body,
        safety: t.skills.safety,
        updatedAt: t.skills.updatedAt,
      })
      .from(t.agentSkills)
      .innerJoin(t.skills, eq(t.agentSkills.skillId, t.skills.id))
      .innerJoin(t.agents, eq(t.agentSkills.agentId, t.agents.id))
      .where(
        and(
          eq(t.agentSkills.agentId, agentId),
          eq(t.agents.workspaceId, ws),
          eq(t.skills.workspaceId, ws),
          eq(t.skills.enabled, true),
        ),
      )
      .orderBy(asc(t.agentSkills.order), asc(t.agentSkills.skillId));
    return rows
      .filter((r) => !isSkillFlagged(effectiveSkillSafety(r.safety, r.body, r.updatedAt.toISOString())))
      .map(({ skillId, name }) => ({ skillId, name }));
  }

  replaceAgentDocs(ws: string, agentId: string, repoId: string, paths: string[]): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ id: t.agents.id })
        .from(t.agents)
        .where(and(eq(t.agents.id, agentId), eq(t.agents.workspaceId, ws)))
        .limit(1);
      const [repo] = await tx
        .select({ id: t.repos.id })
        .from(t.repos)
        .where(and(eq(t.repos.id, repoId), eq(t.repos.workspaceId, ws)))
        .limit(1);
      if (!agent || !repo) return false;
      await tx
        .delete(t.agentContextDocs)
        .where(and(eq(t.agentContextDocs.agentId, agentId), eq(t.agentContextDocs.repoId, repoId)));
      if (paths.length > 0) {
        await tx
          .insert(t.agentContextDocs)
          .values(paths.map((path, order) => ({ agentId, repoId, path, order })));
      }
      return true;
    });
  }

  replaceSkillDocs(ws: string, skillId: string, repoId: string, paths: string[]): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [skill] = await tx
        .select({ id: t.skills.id })
        .from(t.skills)
        .where(and(eq(t.skills.id, skillId), eq(t.skills.workspaceId, ws)))
        .limit(1);
      const [repo] = await tx
        .select({ id: t.repos.id })
        .from(t.repos)
        .where(and(eq(t.repos.id, repoId), eq(t.repos.workspaceId, ws)))
        .limit(1);
      if (!skill || !repo) return false;
      await tx
        .delete(t.skillContextDocs)
        .where(and(eq(t.skillContextDocs.skillId, skillId), eq(t.skillContextDocs.repoId, repoId)));
      if (paths.length > 0) {
        await tx
          .insert(t.skillContextDocs)
          .values(paths.map((path, order) => ({ skillId, repoId, path, order })));
      }
      return true;
    });
  }

  /** Agents (direct, or via an enabled unflagged linked skill) and skills attaching `path`. */
  async usage(ws: string, repoId: string, path: string): Promise<{ agents: number; skills: number }> {
    const direct = await this.db
      .select({ id: t.agentContextDocs.agentId })
      .from(t.agentContextDocs)
      .innerJoin(t.agents, eq(t.agentContextDocs.agentId, t.agents.id))
      .innerJoin(t.repos, eq(t.agentContextDocs.repoId, t.repos.id))
      .where(
        and(
          eq(t.agentContextDocs.repoId, repoId),
          eq(t.agentContextDocs.path, path),
          eq(t.agents.workspaceId, ws),
          eq(t.repos.workspaceId, ws),
        ),
      );
    const skillRows = await this.db
      .select({
        id: t.skills.id,
        enabled: t.skills.enabled,
        body: t.skills.body,
        safety: t.skills.safety,
        updatedAt: t.skills.updatedAt,
      })
      .from(t.skillContextDocs)
      .innerJoin(t.skills, eq(t.skillContextDocs.skillId, t.skills.id))
      .innerJoin(t.repos, eq(t.skillContextDocs.repoId, t.repos.id))
      .where(
        and(
          eq(t.skillContextDocs.repoId, repoId),
          eq(t.skillContextDocs.path, path),
          eq(t.skills.workspaceId, ws),
          eq(t.repos.workspaceId, ws),
        ),
      );
    const agents = new Set(direct.map((r) => r.id));
    const live = skillRows
      .filter((s) => s.enabled && !isSkillFlagged(effectiveSkillSafety(s.safety, s.body, s.updatedAt.toISOString())))
      .map((s) => s.id);
    if (live.length > 0) {
      const via = await this.db
        .select({ id: t.agentSkills.agentId })
        .from(t.agentSkills)
        .innerJoin(t.agents, eq(t.agentSkills.agentId, t.agents.id))
        .where(and(inArray(t.agentSkills.skillId, live), eq(t.agents.workspaceId, ws)));
      for (const r of via) agents.add(r.id);
    }
    return { agents: agents.size, skills: new Set(skillRows.map((s) => s.id)).size };
  }
}
