import { z } from 'zod';
import { fail, ToolError } from '../core/errors.js';
import { ErrorShape, PrArg, RepoArg } from '../core/schemas.js';
import { tool } from './types.js';

/** Placeholder: makes NO API call and always answers "not implemented". */
export const getBlastRadius = tool({
  name: 'get_blast_radius',
  title: 'Blast radius (not implemented)',
  description: 'Not implemented yet: always returns an error that points to get_findings and get_conventions.',
  inputSchema: {
    repo: RepoArg,
    pr: PrArg,
    file: z.string().optional().describe('File path (reserved)'),
    symbol: z.string().optional().describe('Symbol name (reserved)'),
  },
  outputSchema: z.object({ status: z.literal('error'), error: ErrorShape }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async () =>
    fail(
      new ToolError({
        code: 'not_implemented',
        message: 'get_blast_radius is not implemented yet.',
        next: 'use get_findings for review results or get_conventions for repo rules',
      }),
    ),
});
