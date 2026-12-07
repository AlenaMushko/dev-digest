import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadConfig } from '../src/config.js';
import { nullableAnyOf, ListAgentsOutput, Pagination, RunOutput } from '../src/core/schemas.js';
import { createServer } from '../src/server.js';
import { fakeClock, seededApi } from './support/ctx.js';

type Json = Record<string, unknown>;

/** Walk a JSON schema and report every `type: [...]` array (the portability warning). */
function typeArrays(node: unknown, path = '$'): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => typeArrays(n, `${path}[${i}]`));
  if (node === null || typeof node !== 'object') return [];
  const o = node as Json;
  const here = Array.isArray(o.type) ? [path] : [];
  return [...here, ...Object.entries(o).flatMap(([k, v]) => typeArrays(v, `${path}.${k}`))];
}

describe('nullableAnyOf', () => {
  it('keeps explicit null and rejects undefined/other types', () => {
    const s = nullableAnyOf(z.string());
    expect(s.parse(null)).toBeNull();
    expect(s.parse('x')).toBe('x');
    expect(s.safeParse(undefined).success).toBe(false);
    expect(s.safeParse(1).success).toBe(false);
  });

  it('stays required unless the caller adds .optional()', () => {
    expect(z.object({ a: nullableAnyOf(z.string()) }).safeParse({}).success).toBe(false);
    expect(z.object({ a: nullableAnyOf(z.string()).optional() }).safeParse({}).success).toBe(true);
    expect(Pagination.parse({ total: 1, returned: 1, offset: 0, limit: 1, has_more: false, next_offset: null }).next_offset).toBeNull();
  });
});

describe('advertised output schemas', () => {
  it('tools/list has no `type: [...]` arrays, nullable fields are anyOf with a null branch, required is unchanged', async () => {
    const server = createServer({ api: seededApi(), config: loadConfig({}), clock: fakeClock() });
    const client = new Client({ name: 't', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();

    for (const t of tools) expect(typeArrays(t.outputSchema), t.name).toEqual([]);

    const props = (name: string) => (tools.find((t) => t.name === name)!.outputSchema as Json).properties as Record<string, Json & Record<string, any>>;
    const model = props('list_agents').agents!.items.properties.model;
    expect(model.anyOf).toEqual([{ type: 'string' }, { type: 'null' }]);
    expect(props('get_findings').duration_ms!.anyOf).toEqual([{ type: 'number' }, { type: 'null' }]);

    // required-ness is untouched: the nullable `model` is still required inside an agent item,
    // the optional run fields are still not required at the top level
    const items = props('list_agents').agents!.items;
    expect(items.required).toContain('model');
    const top = tools.find((t) => t.name === 'get_findings')!.outputSchema as Json;
    expect(top.required).toEqual(['status']);
  });

  it('zod shapes still accept explicit null', () => {
    expect(ListAgentsOutput.parse({ status: 'ok', agents: [{ id: 'a', name: 'n', enabled: true, description: null, model: null, provider: null }] }).agents![0]!.model).toBeNull();
    expect(RunOutput.parse({ status: 'done', run_id: null, duration_ms: null, cost_usd: null, error_message: null }).cost_usd).toBeNull();
  });
});
