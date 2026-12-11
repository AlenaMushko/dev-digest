import { z } from 'zod';

/**
 * Project Context (F002): repository documents attached to agents / skills and
 * injected into the review prompt as untrusted reference data.
 */

export const ProjectContextDocStatus = z.enum(['included', 'skipped']);
export type ProjectContextDocStatus = z.infer<typeof ProjectContextDocStatus>;

export const ProjectContextSkipReason = z.enum(['not_found', 'too_large', 'unreadable']);
export type ProjectContextSkipReason = z.infer<typeof ProjectContextSkipReason>;

export const ContextAttachment = z.object({
  path: z.string(),
  order: z.number().int(),
  /** 'agent' or the name of the skill the document is inherited from. */
  origin: z.string(),
  skill_id: z.string().nullable(),
  status: ProjectContextDocStatus,
  reason: ProjectContextSkipReason.nullable(),
  tokens: z.number().int().nullable(),
});
export type ContextAttachment = z.infer<typeof ContextAttachment>;

export const ContextAttachmentList = z.object({
  repo_id: z.string(),
  items: z.array(ContextAttachment),
  total_tokens: z.number().int(),
});
export type ContextAttachmentList = z.infer<typeof ContextAttachmentList>;

export const SetContextAttachmentsInput = z.object({
  repo_id: z.string().uuid(),
  paths: z.array(z.string().min(1).max(1024)).max(50),
});
export type SetContextAttachmentsInput = z.infer<typeof SetContextAttachmentsInput>;

export const ContextRepoQuery = z.object({ repo_id: z.string().uuid() });
export type ContextRepoQuery = z.infer<typeof ContextRepoQuery>;

export const ContextFileQuery = z.object({ path: z.string().min(1).max(1024) });
export type ContextFileQuery = z.infer<typeof ContextFileQuery>;

export const SaveContextDocumentInput = z.object({
  // no min(1): an empty path is refused by the service with 400 invalid_context_path (AC-26), not by Zod with 422
  path: z.string().max(1024),
  content: z.string(),
  expected_hash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SaveContextDocumentInput = z.infer<typeof SaveContextDocumentInput>;

export const ContextUsage = z.object({
  path: z.string(),
  agents: z.number().int(),
  skills: z.number().int(),
});
export type ContextUsage = z.infer<typeof ContextUsage>;

export const ProjectContextSnapshotDoc = z.object({
  path: z.string(),
  origin: z.string(),
  status: ProjectContextDocStatus,
  reason: ProjectContextSkipReason.nullable(),
  tokens: z.number().int().nullable(),
  text: z.string().nullable(),
});
export type ProjectContextSnapshotDoc = z.infer<typeof ProjectContextSnapshotDoc>;

export const ProjectContextSnapshot = z.object({
  documents: z.array(ProjectContextSnapshotDoc),
  total_tokens: z.number().int(),
});
export type ProjectContextSnapshot = z.infer<typeof ProjectContextSnapshot>;
