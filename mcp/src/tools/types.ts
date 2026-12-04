/** Shared shape of a tool and what the server hands every handler. */
import type { z, ZodRawShape } from 'zod';
import type { DevDigestApi } from '../api/types.js';
import type { Config } from '../config.js';
import type { Clock } from '../core/clock.js';
import { fail, toToolError, type ToolResult } from '../core/errors.js';
import type { LaunchGuard } from '../core/launch.js';

export interface ToolContext {
  api: DevDigestApi;
  config: Config;
  clock: Clock;
  launches: LaunchGuard;
  /** Fires when the MCP client cancels the call (or its timeout expires — indistinguishable). */
  signal?: AbortSignal | undefined;
  /** Optional progress notification (informational: it does NOT extend the client timeout). */
  progress?: ((message: string, waitedMs: number) => void) | undefined;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDef<S extends ZodRawShape = ZodRawShape> {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  outputSchema: z.ZodTypeAny;
  annotations: ToolAnnotations;
  handler: (args: z.objectOutputType<S, z.ZodTypeAny>, ctx: ToolContext) => Promise<ToolResult>;
}

/** Wrap a handler body so anything thrown becomes an `isError` result with a Next step. */
export async function guarded(body: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await body();
  } catch (e) {
    return fail(toToolError(e));
  }
}

export const tool = <S extends ZodRawShape>(def: ToolDef<S>): ToolDef<S> => def;
