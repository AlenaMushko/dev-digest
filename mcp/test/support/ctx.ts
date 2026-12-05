import { ApiAbortedError } from '../../src/api/errors.js';
import { loadConfig } from '../../src/config.js';
import type { Clock } from '../../src/core/clock.js';
import type { ToolResult } from '../../src/core/errors.js';
import { LaunchGuard } from '../../src/core/launch.js';
import type { ToolContext, ToolDef } from '../../src/tools/types.js';
import { agent, FakeApi, pull, repo } from './fake-api.js';

/** Virtual time: `sleep` advances the clock instantly and records every requested sleep. */
export interface FakeClock extends Clock {
  sleeps: number[];
}
export function fakeClock(start = 1_000_000): FakeClock {
  let t = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      if (signal?.aborted) throw new ApiAbortedError();
      t += ms;
      await Promise.resolve();
      if (signal?.aborted) throw new ApiAbortedError();
    },
  };
}

export function seededApi(): FakeApi {
  return new FakeApi({
    agents: [
      agent({ id: 'a1', name: 'Security' }),
      agent({ id: 'a2', name: 'Perf' }),
      agent({ id: 'a3', name: 'Legacy', enabled: false }),
    ],
    repos: [repo('r1', 'acme/payments-api')],
    pulls: { r1: [pull('p1', 482, 'sha1')] },
  });
}

export function makeCtx(api: FakeApi, over: Partial<ToolContext> = {}): ToolContext & { clock: FakeClock; launches: LaunchGuard } {
  return { api, config: loadConfig({}), clock: fakeClock(), launches: new LaunchGuard(), ...over } as ToolContext & {
    clock: FakeClock;
    launches: LaunchGuard;
  };
}

export const sc = (r: ToolResult): Record<string, any> => r.structuredContent as Record<string, any>;

/** Every structuredContent must satisfy the tool's advertised outputSchema. */
export function call<T extends ToolDef<any>>(t: T, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  return t.handler(args as never, ctx).then((r) => {
    const parsed = t.outputSchema.safeParse(r.structuredContent);
    if (!parsed.success) throw new Error(`${t.name} result breaks its outputSchema: ${parsed.error.message}`);
    return r;
  });
}
