import { pgTable, uuid, text, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { now } from './_shared';
import { agents } from './agents';
import { skills } from './skills';
import { repos } from './repos';

// ============================================================ Project context
// Attachments only (agent/skill -> repo path + order). Document text is never
// stored here (NFR-8): it is read from the clone at run time.

export const agentContextDocs = pgTable(
  'agent_context_docs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    order: integer('order').notNull().default(0),
    createdAt: now(),
  },
  (t) => ({
    agentRepoPathUq: uniqueIndex('agent_context_docs_agent_repo_path_uq').on(
      t.agentId,
      t.repoId,
      t.path,
    ),
    repoPathIdx: index('agent_context_docs_repo_path_idx').on(t.repoId, t.path),
  }),
);

export const skillContextDocs = pgTable(
  'skill_context_docs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    order: integer('order').notNull().default(0),
    createdAt: now(),
  },
  (t) => ({
    skillRepoPathUq: uniqueIndex('skill_context_docs_skill_repo_path_uq').on(
      t.skillId,
      t.repoId,
      t.path,
    ),
    repoPathIdx: index('skill_context_docs_repo_path_idx').on(t.repoId, t.path),
  }),
);
