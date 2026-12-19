import type { GitHubClient, SecretsProvider, CiExportInput } from '@devdigest/shared';
import type { Db } from '../../db/client.js';

/** Ports the ci services receive; built once in `routes.ts` (the module composition root). */
export interface CiDeps {
  db: Db;
  github: () => Promise<GitHubClient>;
  secrets: SecretsProvider;
  /** Structured log sink (NFR-10 sync counts); counts and codes only, never bodies or secrets. */
  log?: (line: string, fields?: Record<string, unknown>) => void;
}

/** An export-family request scoped to one agent of the caller's workspace. */
export interface CiAgentRequest {
  workspaceId: string;
  agentId: string;
  body: CiExportInput;
}
