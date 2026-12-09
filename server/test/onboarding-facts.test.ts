import { describe, it, expect } from 'vitest';
import { collectManifests } from '../src/modules/onboarding/manifests.js';
import { buildFacts, parseEnvNames, factValues } from '../src/modules/onboarding/domain/facts.js';
import { buildRunSteps } from '../src/modules/onboarding/domain/run-steps.js';
import { selectWorkspaceDirs } from '../src/modules/onboarding/domain/ranking.js';
import { MANIFEST_ALLOWLIST } from '../src/modules/onboarding/constants.js';
import type { ManifestReader } from '../src/modules/onboarding/ports.js';
import type { Facts, ManifestFile, ScoredFile } from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-1..AC-7, AC-61, AC-62, EC-11..EC-13, EC-35. */

type ReadResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' };

function spyReader(files: Record<string, ReadResult>, fallback?: ReadResult) {
  const calls: { root: string; rel: string }[] = [];
  const reader: ManifestReader = {
    async read(root, rel) {
      calls.push({ root, rel });
      return files[rel] ?? fallback ?? { ok: false, reason: 'not_found' };
    },
  };
  return { reader, calls };
}

function makeFacts(over: Partial<Facts> = {}): Facts {
  return {
    ecosystem: 'js_ts',
    packageManager: 'pnpm',
    engines: {},
    packageName: null,
    scripts: {},
    dependencies: [],
    workspaceGlobs: [],
    packages: [],
    composeServices: [],
    makeTargets: [],
    envNames: [],
    topDirs: [],
    endpoints: [],
    stack: [],
    manifestsRead: ['package.json'],
    index: new Map(),
    ...over,
  };
}

function scored(path: string, score: number): ScoredFile {
  return { path, pagerank: score, hotness: 0, score };
}

const ROOT = '/clones/acme/app';

describe('collectManifests', () => {
  it('AC-1 reads only allowlisted paths relative to the clone root, never another .env file', async () => {
    const { reader, calls } = spyReader({
      'package.json': { ok: true, text: '{"name":"app","workspaces":["packages/*"]}' },
      'README.md': { ok: true, text: '# app' },
    });
    const res = await collectManifests(reader, ROOT, () => ['packages/api']);
    const allowed = new Set<string>([...MANIFEST_ALLOWLIST, 'packages/api/package.json']);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.root).toBe(ROOT);
      expect(allowed.has(c.rel)).toBe(true);
    }
    const rels = calls.map((c) => c.rel);
    expect(rels).toContain('package.json');
    expect(rels).toContain('packages/api/package.json');
    expect(rels.some((r) => /^\.env(?!\.example$)/.test(r))).toBe(false);
    expect(res.read.map((f) => f.path).sort()).toEqual(['README.md', 'package.json']);
  });

  it('AC-1 passes the root manifests that were read to chooseDirs and reads <dir>/package.json for each chosen dir', async () => {
    let seen: ManifestFile[] = [];
    const { reader, calls } = spyReader({
      'package.json': { ok: true, text: '{"name":"root"}' },
      'packages/a/package.json': { ok: true, text: '{"name":"a"}' },
      'packages/b/package.json': { ok: true, text: '{"name":"b"}' },
    });
    const res = await collectManifests(reader, ROOT, (root) => {
      seen = root;
      return ['packages/a', 'packages/b'];
    });
    expect(seen.map((f) => f.path)).toContain('package.json');
    expect(calls.map((c) => c.rel)).toEqual(
      expect.arrayContaining(['packages/a/package.json', 'packages/b/package.json']),
    );
    expect(res.read.map((f) => f.path)).toEqual(
      expect.arrayContaining(['packages/a/package.json', 'packages/b/package.json']),
    );
  });

  it('AC-4 skips missing, oversize and unreadable files, records path + reason, and continues', async () => {
    const { reader } = spyReader({
      'package.json': { ok: true, text: '{"name":"app"}' },
      Makefile: { ok: false, reason: 'too_large' },
      'docker-compose.yml': { ok: false, reason: 'unreadable' }, // non UTF-8 or escaping symlink
      README: { ok: true, text: 'not allowlisted, never asked' },
    });
    const res = await collectManifests(reader, ROOT, () => []);
    expect(res.read.map((f) => f.path)).toEqual(['package.json']);
    expect(res.skipped).toContainEqual({ path: 'Makefile', reason: 'too_large' });
    expect(res.skipped).toContainEqual({ path: 'docker-compose.yml', reason: 'unreadable' });
    expect(res.skipped).toContainEqual({ path: 'justfile', reason: 'not_found' });
  });

  it('AC-4 reads at most 40 files per generation (the 41st is never read)', async () => {
    let okReads = 0;
    const reader: ManifestReader = {
      async read() {
        okReads += 1;
        return { ok: true, text: '{}' };
      },
    };
    const dirs = Array.from({ length: 60 }, (_, i) => `pkg${String(i).padStart(2, '0')}`);
    const res = await collectManifests(reader, ROOT, () => dirs);
    expect(res.read.length).toBe(40);
    expect(okReads).toBeLessThanOrEqual(40);
    expect(res.read.map((f) => f.path)).not.toContain('pkg59/package.json');
  });

  it('EC-12 (AC-4) a package.json that is a symlink outside the clone arrives as unreadable and is skipped, its text never kept', async () => {
    const { reader } = spyReader({
      'package.json': { ok: false, reason: 'unreadable' },
      'README.md': { ok: true, text: '# ok' },
    });
    const res = await collectManifests(reader, ROOT, () => []);
    expect(res.skipped).toContainEqual({ path: 'package.json', reason: 'unreadable' });
    expect(res.read.map((f) => f.path)).toEqual(['README.md']);
  });
});

describe('parseEnvNames', () => {
  it('AC-3 returns only variable names, validated against ^[A-Z][A-Z0-9_]{0,63}$, values discarded', () => {
    const text = [
      '# comment line',
      'API_KEY=sk-live-hunter2hunter2hunter2',
      'DB_URL=postgres://user:pw@host/db',
      'EMPTY=',
      'lower_case=1',
      '1STARTS_WITH_DIGIT=1',
      `${'A'.repeat(65)}=too-long-name`,
      'HAS SPACE=1',
      'no_equals_line',
    ].join('\n');
    const names = parseEnvNames(text);
    expect([...names].sort()).toEqual(['API_KEY', 'DB_URL', 'EMPTY']);
    const joined = JSON.stringify(names);
    expect(joined).not.toContain('hunter2');
    expect(joined).not.toContain('postgres://');
  });
});

describe('buildFacts', () => {
  const pkg = JSON.stringify({
    name: 'payments-api',
    packageManager: 'pnpm@9.1.0',
    engines: { node: '>=20' },
    scripts: { dev: 'tsx watch src/server.ts', build: 'tsc', test: 'vitest' },
    workspaces: ['packages/*'],
    dependencies: Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`dep-${String(59 - i).padStart(2, '0')}`, '^1.0.0']),
    ),
  });
  const compose = 'services:\n  api:\n    image: node:20\n  db:\n    image: postgres:16\n';
  const makefile = '.PHONY: build test\nbuild:\n\tgo build ./...\ntest:\n\tgo test ./...\n';
  const env = 'API_KEY=hunter2valuehere\nDATABASE_URL=postgres://localhost/db\n';

  const input = {
    manifests: [
      { path: 'package.json', text: pkg },
      { path: 'docker-compose.yml', text: compose },
      { path: 'Makefile', text: makefile },
      { path: '.env.example', text: env },
    ] as ManifestFile[],
    ranked: [scored('src/server.ts', 0.9), scored('src/db/pool.ts', 0.5)],
    edges: [{ from: 'src/server.ts', to: 'src/db/pool.ts' }],
    endpointFacts: [{ path: 'src/server.ts', endpoints: ['GET /users'], crons: [] }],
    topDirs: ['src', 'docs'],
  };

  it('AC-2 derives package, scripts, engines, compose services, make targets, env names, dirs and endpoints deterministically', () => {
    const facts = buildFacts(input);
    expect(facts.ecosystem).toBe('js_ts');
    expect(facts.packageManager).toMatch(/^pnpm/);
    expect(facts.packageName).toBe('payments-api');
    expect(Object.keys(facts.scripts).sort()).toEqual(['build', 'dev', 'test']);
    expect(JSON.stringify(facts.engines)).toContain('>=20');
    expect(facts.composeServices).toEqual(expect.arrayContaining(['api', 'db']));
    expect(facts.makeTargets).toEqual(expect.arrayContaining(['build', 'test']));
    expect(facts.envNames).toEqual(expect.arrayContaining(['API_KEY', 'DATABASE_URL']));
    expect(facts.workspaceGlobs).toContain('packages/*');
    expect([...facts.topDirs].sort()).toEqual(['docs', 'src']);
    expect(facts.endpoints.map((e) => e.value)).toContain('GET /users');
    expect(facts.manifestsRead).toEqual(
      expect.arrayContaining(['package.json', 'docker-compose.yml', 'Makefile', '.env.example']),
    );
  });

  it('AC-2 keeps at most 50 dependency names, sorted', () => {
    const facts = buildFacts(input);
    expect(facts.dependencies.length).toBe(50);
    expect([...facts.dependencies].sort()).toEqual(facts.dependencies);
  });

  it('AC-2 package manager falls back to pnpm when pnpm-workspace.yaml exists, else npm', () => {
    const base = { ...input, manifests: [{ path: 'package.json', text: '{"name":"x"}' }] };
    expect(buildFacts(base).packageManager).toBe('npm');
    const withWs = {
      ...base,
      manifests: [...base.manifests, { path: 'pnpm-workspace.yaml', text: "packages:\n  - 'packages/*'\n" }],
    };
    const facts = buildFacts(withWs);
    expect(facts.packageManager).toBe('pnpm');
    expect(facts.workspaceGlobs).toContain('packages/*');
  });

  it('EC-11 (AC-3) .env.example values never appear anywhere in the facts object', () => {
    const facts = buildFacts(input);
    const dump = JSON.stringify({ ...facts, index: [...facts.index.entries()] });
    expect(dump).not.toContain('hunter2valuehere');
    expect(dump).not.toContain('postgres://localhost/db');
    expect(facts.envNames).toEqual(expect.arrayContaining(['API_KEY']));
  });

  it('AC-2 factValues resolves existing fact ids and returns undefined for unknown ones', () => {
    const facts = buildFacts(input);
    expect(factValues(facts, 'dep:dep-00')).toBeDefined();
    expect(factValues(facts, 'script:dev')).toBeDefined();
    expect(factValues(facts, 'file:src/server.ts')).toBeDefined();
    expect(factValues(facts, 'dep:not-a-dependency')).toBeUndefined();
    expect(factValues(facts, 'file:../../etc/passwd')).toBeUndefined();
  });

  it('AC-2 factValues resolves every fact-id kind of the registry (dir, endpoint, edge, target, service, manifest) and rejects unknown ones', () => {
    const facts = buildFacts({
      ...input,
      ranked: [scored('api/routes.ts', 0.9), scored('db/pool.ts', 0.5)],
      edges: [{ from: 'api/routes.ts', to: 'db/pool.ts' }],
      endpointFacts: [{ path: 'api/routes.ts', endpoints: ['GET /users'], crons: [] }],
      topDirs: ['api', 'db'],
    });
    for (const id of [
      'dir:api',
      'endpoint:GET /users',
      'edge:api->db',
      'target:build',
      'service:api',
      'manifest:package.json',
    ]) {
      expect(factValues(facts, id), id).toBeDefined();
    }
    for (const id of ['dir:nope', 'endpoint:GET /nope', 'edge:db->api', 'target:nope', 'service:nope', 'manifest:nope.json']) {
      expect(factValues(facts, id), id).toBeUndefined();
    }
  });

  it('AC-7 same snapshot and file contents twice give deep-equal facts', () => {
    const a = buildFacts(input);
    const b = buildFacts(JSON.parse(JSON.stringify(input)));
    expect(b).toEqual(a);
    expect(JSON.stringify([...a.index.entries()])).toBe(JSON.stringify([...b.index.entries()]));
  });

  it('AC-62 ecosystem is js_ts when a root or workspace package.json was read', () => {
    expect(buildFacts({ ...input, manifests: [{ path: 'package.json', text: '{}' }] }).ecosystem).toBe('js_ts');
    expect(
      buildFacts({ ...input, manifests: [{ path: 'packages/a/package.json', text: '{"name":"a"}' }] }).ecosystem,
    ).toBe('js_ts');
  });

  it('AC-62 a python-only repo is ecosystem other and pyproject is used as a stack fact only (no run steps)', () => {
    const facts = buildFacts({
      ...input,
      manifests: [{ path: 'pyproject.toml', text: '[project]\nname = "svc"\nrequires-python = ">=3.11"\n' }],
      ranked: [],
      edges: [],
      endpointFacts: [],
      topDirs: ['svc'],
    });
    expect(facts.ecosystem).toBe('other');
    expect(facts.stack.length).toBeGreaterThan(0);
    expect(buildRunSteps(facts).steps).toEqual([]);
  });
});

describe('selectWorkspaceDirs', () => {
  it('AC-5 picks the 20 highest-score workspace dirs of 30 and reports the total (EC-13)', () => {
    const ranked: ScoredFile[] = [];
    for (let i = 0; i < 30; i++) ranked.push(scored(`packages/p${String(i).padStart(2, '0')}/index.ts`, (i + 1) / 100));
    const res = selectWorkspaceDirs(['packages/*'], ranked, 20);
    expect(res.total).toBe(30);
    expect(res.dirs.length).toBe(20);
    expect(res.dirs[0]).toBe('packages/p29');
    expect(res.dirs[19]).toBe('packages/p10');
    expect(res.dirs).not.toContain('packages/p09');
  });

  it('EC-13 (AC-5) monorepo with more than 20 packages: includes 20, total records all', () => {
    const ranked = Array.from({ length: 25 }, (_, i) => scored(`apps/a${String(i).padStart(2, '0')}/x.ts`, 0.1));
    const res = selectWorkspaceDirs(['apps/*'], ranked, 20);
    expect(res.dirs.length).toBe(20);
    expect(res.total).toBe(25);
    // equal sums: ties by path ascending
    expect(res.dirs).toEqual(Array.from({ length: 20 }, (_, i) => `apps/a${String(i).padStart(2, '0')}`));
  });

  it('AC-5 ranks a dir by the SUM of its files scores, ties by path ascending', () => {
    const ranked = [
      scored('packages/many/a.ts', 0.3),
      scored('packages/many/b.ts', 0.3),
      scored('packages/one/a.ts', 0.5),
      scored('packages/b-tie/a.ts', 0.2),
      scored('packages/a-tie/a.ts', 0.2),
    ];
    const res = selectWorkspaceDirs(['packages/*'], ranked, 20);
    expect(res.dirs).toEqual(['packages/many', 'packages/one', 'packages/a-tie', 'packages/b-tie']);
  });

  it('AC-5 only dirs matching a workspace glob and holding ranked files qualify', () => {
    const ranked = [scored('packages/a/x.ts', 0.4), scored('tools/b/x.ts', 0.9), scored('src/x.ts', 0.8)];
    const res = selectWorkspaceDirs(['packages/*'], ranked, 20);
    expect(res.dirs).toEqual(['packages/a']);
    expect(res.total).toBe(1);
  });

  it('AC-5 regex metacharacters in an untrusted workspace glob are literal and never throw', () => {
    const ranked = [scored('aXb/c/x.ts', 0.5), scored('a.b/c/x.ts', 0.4), scored('pack(ages/x/y.ts', 0.3)];
    // "." must not act as a wildcard
    expect(selectWorkspaceDirs(['a.b/*'], ranked, 20).dirs).toEqual(['a.b/c']);
    // an unbalanced "(" / "[" would be an invalid RegExp if interpolated raw
    expect(() => selectWorkspaceDirs(['pack(ages/*', '[', '(a+)+$', '\\'], ranked, 20)).not.toThrow();
    expect(selectWorkspaceDirs(['pack(ages/*'], ranked, 20).dirs).toEqual(['pack(ages/x']);
  });

  it('AC-5 a pathological glob and a deep path complete quickly (no catastrophic backtracking)', () => {
    const deep = `${Array.from({ length: 60 }, () => 'a').join('/')}/file.ts`;
    const ranked = [scored(deep, 0.5)];
    const hostile = [`${'**/'.repeat(30)}never`, `${'*'.repeat(40)}x`, '(a*)*b'];
    const t0 = Date.now();
    selectWorkspaceDirs(hostile, ranked, 20);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('buildRunSteps', () => {
  const full = makeFacts({
    packageManager: 'pnpm',
    scripts: { zeta: 'z', test: 't', dev: 'd', alpha: 'a', build: 'b', start: 's', lint: 'l', typecheck: 'tc' },
    composeServices: ['db'],
    manifestsRead: ['package.json', '.env.example', 'docker-compose.yml'],
    envNames: ['API_KEY'],
  });

  it('AC-6 renders the closed ordered list with stable ids and caps it at 10', () => {
    const { steps } = buildRunSteps(full);
    expect(steps.map((s) => s.command)).toEqual([
      'pnpm install',
      'cp .env.example .env',
      'docker compose up -d',
      'pnpm dev',
      'pnpm start',
      'pnpm build',
      'pnpm test',
      'pnpm lint',
      'pnpm typecheck',
      'pnpm alpha',
    ]);
    expect(steps.map((s) => s.id).slice(0, 4)).toEqual([
      'step:install',
      'step:env',
      'step:compose',
      'step:script:dev',
    ]);
    expect(steps.length).toBeLessThanOrEqual(10);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });

  it('AC-6 npm repos render npm install / npm run <script>; env and compose steps only when those files were read', () => {
    const { steps } = buildRunSteps(
      makeFacts({ packageManager: 'npm', scripts: { dev: 'd', test: 't' }, manifestsRead: ['package.json'] }),
    );
    expect(steps.map((s) => s.command)).toEqual(['npm install', 'npm run dev', 'npm run test']);
  });

  it('AC-6 Makefile targets (priority list) come after root scripts, remaining scripts alphabetically last', () => {
    const { steps } = buildRunSteps(
      makeFacts({
        packageManager: 'pnpm',
        scripts: { dev: 'd', alpha: 'a' },
        makeTargets: ['test', 'build'],
        manifestsRead: ['package.json', 'Makefile'],
      }),
    );
    expect(steps.map((s) => s.command)).toEqual([
      'pnpm install',
      'pnpm dev',
      'make build',
      'make test',
      'pnpm alpha',
    ]);
  });

  it('AC-7 identical facts give identical steps', () => {
    expect(buildRunSteps(full)).toEqual(buildRunSteps(structuredClone(full)));
  });

  it('AC-61 hostile script, target and service names are excluded from RUN_STEPS and counted', () => {
    const { steps, droppedCommands } = buildRunSteps(
      makeFacts({
        packageManager: 'pnpm',
        scripts: {
          dev: 'd',
          'x;rm -rf': 'evil',
          '-rf': 'evil',
          ['a'.repeat(65)]: 'too long',
          'build:prod': 'ok-with-colon',
        },
        makeTargets: ['build', '%.o', '$(CC)', 'a/b'],
        composeServices: ['db'],
        manifestsRead: ['package.json', 'Makefile'],
      }),
    );
    const commands = steps.map((s) => s.command);
    expect(commands).toContain('pnpm dev');
    expect(commands).toContain('pnpm build:prod');
    expect(commands).toContain('make build');
    for (const c of commands) {
      expect(c).not.toMatch(/[;$%]|-rf|rm /);
    }
    expect(commands.some((c) => c.includes('a'.repeat(65)))).toBe(false);
    // 3 script names + 3 target names are invalid
    expect(droppedCommands).toBe(6);
  });

  it('EC-35 (AC-61) a script named "x;rm -rf" or "-rf" is excluded, counted and never rendered', () => {
    const { steps, droppedCommands } = buildRunSteps(
      makeFacts({ scripts: { 'x;rm -rf': 'evil', '-rf': 'evil', test: 't' } }),
    );
    expect(steps.map((s) => s.command)).toEqual(['pnpm install', 'pnpm test']);
    expect(droppedCommands).toBe(2);
  });
});
