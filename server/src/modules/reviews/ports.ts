import type { IntentTraceInfo, ProjectContextSnapshot } from '@devdigest/shared';
import type { IntentPromptInput, ProjectDoc } from '@devdigest/reviewer-core';

/**
 * Ports owned by the reviews module (onion §5): the run executor depends on
 * these narrow interfaces, never on another module's service.
 */

/** One enabled skill as it goes into the review prompt. */
export interface PromptSkill {
  name: string;
  version: number;
  body: string;
}

/** Source of the skills an agent's review prompt carries. */
export interface PromptSkillsSource {
  /**
   * The agent's attached skills in `agent_skills.order`, with globally
   * disabled skills (`skills.enabled = false`) already dropped.
   */
  loadPromptSkills(agentId: string): Promise<PromptSkill[]>;
}

/** Derived PR intent for a run (Intent Layer). Implemented by the intent module. */
export interface PrIntentProvider {
  ensure(
    workspaceId: string,
    prId: string,
    opts: { diff: { raw: string }; log: { info(msg: string): void } },
  ): Promise<{ prompt: IntentPromptInput; trace: IntentTraceInfo }>;
}

/** Run-time project-context resolution (F002). Implemented by ProjectContextService. */
export interface ProjectContextSource {
  resolveForRun(input: {
    workspaceId: string;
    agentId: string;
    repo: { id: string; clonePath: string | null };
  }): Promise<{ docs: ProjectDoc[]; snapshot: ProjectContextSnapshot }>;
}

/** Process-wide slot queue limiting concurrent multi-agent agent runs. */
export interface AgentSlotQueue {
  add(task: () => Promise<void>): Promise<unknown>;
}
