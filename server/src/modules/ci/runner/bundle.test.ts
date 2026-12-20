import { describe, it, expect } from 'vitest';
import { builtinModules } from 'node:module';
import { getRunnerBundle } from './bundle.js';

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/** Static `import ... from 'x'` / `import 'x'` / `import('x')` / `require('x')` specifiers of an ES module text. */
function specifiers(src: string): string[] {
  const out = new Set<string>();
  const rx = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;
  for (const m of src.matchAll(rx)) out.add(m[1]!);
  return [...out];
}

describe('runner bundle (AC-19)', () => {
  it('AC-19: is a non-empty ES module string', async () => {
    const src = await getRunnerBundle();
    expect(typeof src).toBe('string');
    expect(src.length).toBeGreaterThan(1000);
  });

  it('AC-19: imports only Node built-in modules (everything else is inlined)', async () => {
    const bad = specifiers(await getRunnerBundle()).filter((s) => !BUILTINS.has(s));
    expect(bad).toEqual([]);
  });

  it('AC-19: targets node22 syntax and is ESM (no CommonJS wrapper, no top-level module.exports)', async () => {
    const src = await getRunnerBundle();
    expect(src).not.toMatch(/\bmodule\.exports\b/);
    expect(src).toMatch(/\bimport\b|\bexport\b|import\.meta/);
  });

  it('AC-19: contains no server, database or secret-store code', async () => {
    const src = await getRunnerBundle();
    for (const forbidden of ['drizzle-orm', 'postgres', 'fastify', 'LocalSecretsProvider']) {
      expect(src, forbidden).not.toContain(forbidden);
    }
  });

  it('AC-19: is deterministic across calls (cached or rebuilt byte-identically)', async () => {
    expect(await getRunnerBundle()).toBe(await getRunnerBundle());
  });

  it('AC-19: loads as a module in a clean Node process without any node_modules (smoke)', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { spawnSync } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'dd-bundle-'));
    try {
      const f = join(dir, 'agent-runner.mjs');
      writeFileSync(f, await getRunnerBundle());
      const r = spawnSync(process.execPath, [f], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' }, timeout: 20_000 });
      // No event/args: it must fail as a handled runner failure, not an import/syntax error.
      expect(r.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|SyntaxError|Cannot find (module|package)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
