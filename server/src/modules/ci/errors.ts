import { AppError } from '../../platform/errors.js';

/**
 * Export-to-CI error codes → HTTP status (spec R2 / ACs). The code is the stable
 * machine-readable part of the `{ error: { code, message, details } }` envelope.
 */
export const CI_ERROR_STATUS = {
  repo_not_in_workspace: 404,
  agent_not_found: 404,
  provider_unsupported: 422,
  workflow_invalid: 422,
  unsafe_snapshot_path: 422,
  invalid_base: 422,
  installation_exists: 409,
  snapshot_stale: 409,
  export_in_progress: 409,
  branch_conflict: 409,
  branch_conflict_paths: 409,
  branch_moved: 409,
  owned_files_conflict: 409,
  pr_create_failed: 502,
  github_forbidden: 403,
  github_unauthorized: 401,
  github_not_found: 404,
  github_rejected: 422,
} as const;

export type CiErrorCode = keyof typeof CI_ERROR_STATUS;

export class CiError extends AppError {
  constructor(
    code: CiErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(code, message, CI_ERROR_STATUS[code], details);
    this.name = 'CiError';
  }
}
