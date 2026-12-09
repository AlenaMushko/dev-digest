import type { ProjectContextSkipReason } from '@devdigest/shared';

export interface TokenEstimator {
  count(text: string): number;
}

export type DocReadResult =
  | { ok: true; text: string }
  | { ok: false; reason: ProjectContextSkipReason };

export type DocVersionedResult =
  | { ok: true; text: string; hash: string }
  | { ok: false; reason: ProjectContextSkipReason };

export type DocWriteResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' };

/** The slice of a request logger the save use case needs. */
export type SaveLog = { info(obj: Record<string, unknown>, msg: string): void };

export interface DocumentSource {
  /** `null` = the clone root is missing or not a directory. */
  discover(cloneRoot: string): Promise<{ path: string; size: number }[] | null>;
  readText(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<DocReadResult>;
  /** Like `readText`, plus the SHA-256 (hex) of the exact bytes read. */
  readTextVersioned(
    cloneRoot: string,
    rel: string,
    opts: { maxBytes: number },
  ): Promise<DocVersionedResult>;
  /** Atomic write of an existing, contained regular file. */
  writeText(cloneRoot: string, rel: string, bytes: Uint8Array): Promise<DocWriteResult>;
}

/** Every method is scoped to the workspace (joins agents / skills / repos on it). */
export interface ProjectContextRepository {
  findRepo(ws: string, repoId: string): Promise<{ id: string; clonePath: string | null } | null>;
  findAgent(ws: string, agentId: string): Promise<{ id: string } | null>;
  findSkill(ws: string, skillId: string): Promise<{ id: string; name: string } | null>;
  agentDocs(ws: string, agentId: string, repoId: string): Promise<{ path: string; order: number }[]>;
  skillDocs(
    ws: string,
    skillIds: string[],
    repoId: string,
  ): Promise<{ skillId: string; path: string; order: number }[]>;
  promptSkillsOf(ws: string, agentId: string): Promise<{ skillId: string; name: string }[]>;
  /** `false` = owner or repo not in the workspace, nothing written. */
  replaceAgentDocs(ws: string, agentId: string, repoId: string, paths: string[]): Promise<boolean>;
  replaceSkillDocs(ws: string, skillId: string, repoId: string, paths: string[]): Promise<boolean>;
  usage(ws: string, repoId: string, path: string): Promise<{ agents: number; skills: number }>;
}

export interface ProjectContextDeps {
  repo: ProjectContextRepository;
  tokens: TokenEstimator;
  docs: DocumentSource;
}
