import { describe, it, expect } from 'vitest';
import { detectComponents } from '../src/modules/onboarding/domain/components.js';
import { buildFacts } from '../src/modules/onboarding/domain/facts.js';
import type { DetectedComponents, ManifestFile, ScoredFile } from '../src/modules/onboarding/types.js';

/**
 * Spec: specs/onboarding-generator/system-diagram/spec.md (AC-1 .. AC-11, EC-1 .. EC-8, EC-10, EC-11,
 * EC-13, EC-15, EC-24). `detectComponents` is pure: manifests + facts + ranked files in, components
 * and edges out. Facts are built with the real `buildFacts` (it is not a stub).
 */

const KINDS = ['proxy', 'client', 'server', 'auth', 'database', 'cache', 'queue', 'storage', 'email'];
const scored = (path: string, score = 0.1): ScoredFile => ({ path, pagerank: score, hotness: 0, score });
const pkg = (deps: Record<string, string>, devDeps: Record<string, string> = {}): string =>
  JSON.stringify({ name: 'x', dependencies: deps, devDependencies: devDeps });

function topDirsOf(ranked: ScoredFile[]): string[] {
  return [...new Set(ranked.filter((f) => f.path.includes('/')).map((f) => f.path.split('/')[0]!))];
}

function run(files: Record<string, string>, ranked: ScoredFile[] = []) {
  const manifests: ManifestFile[] = Object.entries(files).map(([path, text]) => ({ path, text }));
  const facts = buildFacts({ manifests, ranked, edges: [], endpointFacts: [], topDirs: topDirsOf(ranked) });
  const res = detectComponents({ manifests, facts, ranked });
  return { res, facts, manifests };
}

const named = (res: DetectedComponents, name: string) => res.components.find((c) => c.name === name);
const ofKind = (res: DetectedComponents, kind: string) => res.components.filter((c) => c.kind === kind);
const edgeNames = (res: DetectedComponents): string[] =>
  res.edges.map((e) => `${res.components[e.from]!.name}->${res.components[e.to]!.name}`);

const COOKBOOK: Record<string, string> = {
  'backend/package.json': pkg({ '@nestjs/core': '^10.3.1', '@prisma/client': '^5.0.0' }, { prisma: '^5.0.0' }),
  'fe/package.json': pkg({ react: '^18.2.0' }),
  'docker-compose.yml': [
    'services:',
    '  app:',
    '    build: ./backend',
    '    depends_on:',
    '      - db',
    '  web:',
    '    build:',
    '      context: ./fe',
    '    depends_on:',
    '      - app',
    '  db:',
    '    image: postgres:16',
    '',
  ].join('\n'),
  '.env.example': 'AWS_S3_BUCKET=secretvalue\nSES_REGION=eu-west-1\nJWT_SECRET=abc\n',
};
const COOKBOOK_RANKED = [scored('backend/src/main.ts', 0.5), scored('fe/src/App.tsx', 0.4)];

describe('detectComponents', () => {
  it('EC-1 (AC-1, AC-4, AC-5, AC-7, AC-9, AC-12) CookBook-shaped repo: six nodes in kind order, edges React -> NestJS -> the rest, Prisma on the database edge', () => {
    const { res } = run(COOKBOOK, COOKBOOK_RANKED);
    expect(res.components.map((c) => `${c.kind}:${c.name}:${c.version}`)).toEqual([
      'client:React:18',
      'server:NestJS:10',
      'auth:JWT:null',
      'database:PostgreSQL:16',
      'storage:AWS S3:null',
      'email:AWS SES:null',
    ]);
    expect(res.components.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(res.edges).toEqual([
      { from: 0, to: 1, label: '' },
      { from: 1, to: 2, label: '' },
      { from: 1, to: 3, label: 'Prisma' },
      { from: 1, to: 4, label: '' },
      { from: 1, to: 5, label: '' },
    ]);
  });

  it('AC-1 returns components of the contract shape (kind of the nine, name, version string|null, 1..5 evidence) and does not mutate or perform I/O on its input', () => {
    const { facts, manifests, res: first } = run(COOKBOOK, COOKBOOK_RANKED);
    expect(first.components.length).toBeGreaterThan(0);
    for (const c of first.components) {
      expect(KINDS).toContain(c.kind);
      expect(typeof c.name).toBe('string');
      expect(c.version === null || typeof c.version === 'string').toBe(true);
      expect(c.evidence.length).toBeGreaterThanOrEqual(1);
      expect(c.evidence.length).toBeLessThanOrEqual(5);
    }
    const before = JSON.stringify({ manifests, ranked: COOKBOOK_RANKED, facts: [...facts.index.entries()] });
    detectComponents({ manifests, facts, ranked: COOKBOOK_RANKED });
    expect(JSON.stringify({ manifests, ranked: COOKBOOK_RANKED, facts: [...facts.index.entries()] })).toBe(before);
  });

  // ---------------------------------------------------------------- AC-2
  it.each([
    ['react', 'client', 'React'],
    ['next', 'client', 'Next.js'],
    ['vue', 'client', 'Vue'],
    ['@angular/core', 'client', 'Angular'],
    ['svelte', 'client', 'Svelte'],
    ['@nestjs/core', 'server', 'NestJS'],
    ['express', 'server', 'Express'],
    ['fastify', 'server', 'Fastify'],
    ['koa', 'server', 'Koa'],
    ['bullmq', 'queue', 'BullMQ'],
    ['nodemailer', 'email', 'Nodemailer'],
    ['jsonwebtoken', 'auth', 'JWT'],
    ['@nestjs/jwt', 'auth', 'JWT'],
    ['passport-jwt', 'auth', 'JWT'],
    ['passport', 'auth', 'Passport'],
  ])('AC-2 dependency %s maps to %s %s through the closed table', (dep, kind, name) => {
    const { res } = run({ 'package.json': pkg({ [dep]: '^1.0.0' }) });
    const c = named(res, name);
    expect(c).toBeDefined();
    expect(c!.kind).toBe(kind);
  });

  it.each([
    ['postgres', 'database', 'PostgreSQL'],
    ['mysql', 'database', 'MySQL'],
    ['mariadb', 'database', 'MariaDB'],
    ['mongo', 'database', 'MongoDB'],
    ['redis', 'cache', 'Redis'],
    ['memcached', 'cache', 'Memcached'],
    ['rabbitmq', 'queue', 'RabbitMQ'],
    ['minio/minio', 'storage', 'MinIO'],
    ['nginx', 'proxy', 'nginx'],
    ['traefik', 'proxy', 'Traefik'],
    ['caddy', 'proxy', 'Caddy'],
  ])('AC-2 compose image %s maps to %s %s through the closed table', (image, kind, name) => {
    const { res } = run({ 'docker-compose.yml': `services:\n  svc:\n    image: ${image}\n` });
    const c = named(res, name);
    expect(c).toBeDefined();
    expect(c!.kind).toBe(kind);
  });

  it('AC-2 unknown dependencies, images and env names create no component; README text, directory names and file names never do', () => {
    const ranked = [scored('redis/index.ts'), scored('s3/upload.ts'), scored('postgres/x.ts')];
    const { res } = run(
      {
        'package.json': pkg({ lodash: '^4', 'left-pad': '^1' }, { vitest: '^2' }),
        'docker-compose.yml': 'services:\n  weird:\n    image: acme/internal-thing:3\n',
        '.env.example': 'APP_PORT=3000\nFOO_BAR=1\n',
        'README.md': '# Uses S3, Redis, PostgreSQL, JWT, nginx and React for everything.\n',
      },
      ranked,
    );
    expect(res.components).toEqual([]);
    expect(res.edges).toEqual([]);
  });

  // ---------------------------------------------------------------- AC-3 / EC-2 / EC-3 / EC-4
  it.each([
    ['^10.3.1', '10'],
    ['~18.2', '18'],
    ['^18.2.0', '18'],
  ])('AC-3 framework range %s gives version %s', (range, version) => {
    const { res } = run({ 'package.json': pkg({ react: range, express: range }) });
    expect(named(res, 'React')!.version).toBe(version);
    expect(named(res, 'Express')!.version).toBe(version);
  });

  it.each(['workspace:*', 'latest', '*', 'github:user/repo#main', 'git+https://example.com/x.git'])(
    'EC-4 (AC-3) framework dependency %s gives no version',
    (range) => {
      const { res } = run({ 'package.json': pkg({ react: range, '@nestjs/core': range }) });
      expect(named(res, 'React')!.version).toBeNull();
      expect(named(res, 'NestJS')!.version).toBeNull();
    },
  );

  it.each([
    ['16-alpine', '16'],
    ['16', '16'],
    ['latest', null],
    ['"]x', null],
    ['', null],
  ])('EC-2 (AC-3, AC-15) compose image tag %j gives version %j and a closed name', (tag, version) => {
    const image = tag === '' ? 'postgres' : `postgres:${tag}`;
    const { res } = run({ 'docker-compose.yml': `services:\n  db:\n    image: ${image}\n` });
    const db = named(res, 'PostgreSQL');
    expect(db).toBeDefined();
    expect(db!.version).toBe(version);
  });

  it('EC-3 (AC-3) the driver "pg ^8.11" never gives PostgreSQL 8; with the image postgres:16 the version is 16', () => {
    const driverOnly = run({ 'package.json': pkg({ pg: '^8.11.0' }) }).res;
    expect(driverOnly.components.some((c) => c.version === '8')).toBe(false);
    expect(driverOnly.components.filter((c) => c.name === 'PostgreSQL').every((c) => c.version === null)).toBe(true);
    const both = run({
      'package.json': pkg({ pg: '^8.11.0' }),
      'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n',
    }).res;
    expect(both.components.filter((c) => c.name === 'PostgreSQL')).toHaveLength(1);
    expect(named(both, 'PostgreSQL')!.version).toBe('16');
  });

  it('AC-3 every returned version is null or matches ^\\d{1,4}(\\.\\d{1,4})?$', () => {
    const { res } = run(COOKBOOK, COOKBOOK_RANKED);
    for (const c of res.components) expect(c.version === null || /^\d{1,4}(\.\d{1,4})?$/.test(c.version)).toBe(true);
  });

  // ---------------------------------------------------------------- AC-4 / EC-8
  it('EC-8 (AC-4) @nestjs/core with express and fastify in one manifest gives exactly one server component, NestJS', () => {
    const { res } = run({ 'package.json': pkg({ '@nestjs/core': '^10.0.0', express: '^4.18.0', fastify: '^5.0.0' }) });
    expect(ofKind(res, 'server').map((c) => c.name)).toEqual(['NestJS']);
  });

  it('AC-4 at most one server and one client per package.json (express+fastify, react+vue)', () => {
    const { res } = run({ 'package.json': pkg({ express: '^4.0.0', fastify: '^5.0.0', react: '^18.0.0', vue: '^3.0.0' }) });
    expect(ofKind(res, 'server')).toHaveLength(1);
    expect(ofKind(res, 'client')).toHaveLength(1);
  });

  // ---------------------------------------------------------------- AC-5 / EC-5
  it.each([
    ['@prisma/client', 'Prisma'],
    ['prisma', 'Prisma'],
    ['typeorm', 'TypeORM'],
    ['drizzle-orm', 'Drizzle'],
    ['sequelize', 'Sequelize'],
    ['knex', 'Knex'],
    ['mongoose', 'Mongoose'],
  ])('AC-5 ORM dependency %s becomes the label %s of the server -> database edge and never a node', (dep, label) => {
    const { res } = run({
      'package.json': pkg({ express: '^4.0.0', [dep]: '^1.0.0' }),
      'docker-compose.yml': 'services:\n  db:\n    image: postgres:16\n',
    });
    expect(res.components.some((c) => c.name === label)).toBe(false);
    const server = ofKind(res, 'server')[0]!;
    const db = named(res, 'PostgreSQL')!;
    const edge = res.edges.find((e) => e.from === server.index && e.to === db.index);
    expect(edge).toBeDefined();
    expect(edge!.label).toBe(label);
  });

  it('EC-5 (AC-5) an ORM dependency without a database component: no node, no edge label, ORM absent from the result', () => {
    const { res } = run({
      'package.json': pkg({ '@nestjs/core': '^10.0.0', react: '^18.0.0', '@prisma/client': '^5.0.0' }),
    });
    expect(JSON.stringify(res)).not.toContain('Prisma');
    expect(res.edges.every((e) => e.label === '')).toBe(true);
  });

  // ---------------------------------------------------------------- AC-6 / EC-11 / EC-13
  it('AC-6 list-form depends_on: a service of one component depending on a service of another gives an edge (rule 4)', () => {
    const { res } = run({
      'docker-compose.yml': [
        'services:',
        '  db:',
        '    image: postgres:16',
        '    depends_on:',
        '      - cache',
        '  cache:',
        '    image: redis:7',
        '',
      ].join('\n'),
    });
    expect(edgeNames(res)).toEqual(['PostgreSQL->Redis']);
  });

  it('AC-6 map-form depends_on gives the same edge', () => {
    const { res } = run({
      'docker-compose.yml': [
        'services:',
        '  db:',
        '    image: postgres:16',
        '    depends_on:',
        '      cache:',
        '        condition: service_healthy',
        '  cache:',
        '    image: redis:7',
        '',
      ].join('\n'),
    });
    expect(edgeNames(res)).toEqual(['PostgreSQL->Redis']);
  });

  it('AC-6 build as a string and as a nested context maps a service to the single component of <context>/package.json', () => {
    const { res } = run({
      'fe/package.json': pkg({ react: '^18.0.0' }),
      'ui/package.json': pkg({ vue: '^3.0.0' }),
      'docker-compose.yml': [
        'services:',
        '  pg:',
        '    image: postgres:16',
        '    depends_on: [site]',
        '  my:',
        '    image: mysql:8',
        '    depends_on: [panel]',
        '  site:',
        '    build: ./fe',
        '  panel:',
        '    build:',
        '      context: ./ui',
        '',
      ].join('\n'),
    });
    expect(edgeNames(res)).toEqual(expect.arrayContaining(['PostgreSQL->React', 'MySQL->Vue']));
  });

  it('EC-11 (AC-6) an interpolated, anchored, aliased or over-80-character image is ignored without error', () => {
    const long = `postgres:${'a'.repeat(90)}`;
    let out: DetectedComponents | undefined;
    expect(() => {
      out = run({
        'docker-compose.yml': [
          'x-common: &common',
          '  restart: always',
          'services:',
          '  a:',
          '    image: ${PG_IMAGE}',
          '  b:',
          '    image: &img postgres:16',
          '  c:',
          '    image: *img',
          '  d:',
          '    <<: *common',
          `    image: ${long}`,
          '',
        ].join('\n'),
      }).res;
    }).not.toThrow();
    expect(out!.components.some((c) => c.name === 'PostgreSQL')).toBe(false);
  });

  it('EC-13 (AC-9) depends_on naming an unknown service or two services of one component gives no edge and no self-edge', () => {
    const { res } = run({
      'docker-compose.yml': [
        'services:',
        '  db1:',
        '    image: postgres:16',
        '    depends_on: [ghost, db2]',
        '  db2:',
        '    image: postgres:15',
        '',
      ].join('\n'),
    });
    expect(res.edges).toEqual([]);
  });

  // ---------------------------------------------------------------- AC-7 / EC-15
  it('AC-7 .env.example names create components of that kind with null version; values never appear', () => {
    const { res } = run({
      '.env.example': [
        'AWS_S3_BUCKET=secretvalue',
        'AWS_SES_REGION=eu-west-1',
        'SES_FROM=a@b.c',
        'JWT_SECRET=hunter2hunter2',
        'REDIS_URL=redis://cachehost',
        'UNRELATED_NAME=1',
        '',
      ].join('\n'),
    });
    const got = res.components.map((c) => `${c.kind}:${c.name}:${c.version}`).sort();
    expect(got).toEqual(['auth:JWT:null', 'cache:Redis:null', 'email:AWS SES:null', 'storage:AWS S3:null']);
    const all = JSON.stringify(res);
    for (const v of ['secretvalue', 'hunter2hunter2', 'cachehost', 'eu-west-1']) expect(all).not.toContain(v);
  });

  it('EC-15 (AC-1, AC-2) a secret-looking image tag is redacted before parsing: no version, no secret in the output', () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const { res } = run({ 'docker-compose.yml': `services:\n  db:\n    image: postgres:${secret}\n` });
    expect(JSON.stringify(res)).not.toContain(secret);
    expect(res.components.filter((c) => c.name === 'PostgreSQL').every((c) => c.version === null)).toBe(true);
  });

  // ---------------------------------------------------------------- AC-8 / EC-6 / EC-7 / EC-10
  it('EC-6 (AC-8, AC-9) two React clients (fe, admin) merge into one React node with an edge to the primary server', () => {
    const { res } = run({
      'fe/package.json': pkg({ react: '^18.0.0' }),
      'admin/package.json': pkg({ react: '^18.0.0' }),
      'backend/package.json': pkg({ '@nestjs/core': '^10.0.0' }),
    });
    expect(ofKind(res, 'client')).toHaveLength(1);
    expect(edgeNames(res)).toEqual(['React->NestJS']);
  });

  it('EC-7 (AC-8, AC-9) two different client frameworks give two client nodes, both connected to the primary server by rule 1', () => {
    const { res } = run({
      'fe/package.json': pkg({ react: '^18.0.0' }),
      'admin/package.json': pkg({ vue: '^3.0.0' }),
      'backend/package.json': pkg({ '@nestjs/core': '^10.0.0' }),
    });
    expect(ofKind(res, 'client').map((c) => c.name).sort()).toEqual(['React', 'Vue']);
    expect(edgeNames(res).sort()).toEqual(['React->NestJS', 'Vue->NestJS']);
  });

  it('AC-8 a merged component takes its version from the root manifest first, otherwise from the manifest with the smallest path', () => {
    const rootFirst = run({
      'package.json': pkg({ react: '^17.0.0' }),
      'fe/package.json': pkg({ react: '^18.0.0' }),
    }).res;
    expect(named(rootFirst, 'React')!.version).toBe('17');
    const byPath = run({
      'fe/package.json': pkg({ react: '^18.0.0' }),
      'admin/package.json': pkg({ react: '^19.0.0' }),
    }).res;
    expect(ofKind(byPath, 'client')).toHaveLength(1);
    expect(named(byPath, 'React')!.version).toBe('19');
  });

  it('EC-10 (AC-8) more than 12 components: the first 12 in kind order, indices 0..11, edges only among kept components', () => {
    const files: Record<string, string> = {};
    const deps = ['react', 'next', 'vue', '@angular/core', 'svelte', 'express', 'fastify', 'koa', '@nestjs/core'];
    deps.forEach((d, i) => {
      files[`pkgs/p${i}/package.json`] = pkg({ [d]: '^1.0.0' });
    });
    files['docker-compose.yml'] = [
      'services:',
      ...['nginx', 'traefik', 'caddy', 'postgres', 'mysql', 'mariadb', 'mongo'].flatMap((img, i) => [
        `  s${i}:`,
        `    image: ${img}`,
      ]),
      '',
    ].join('\n');
    const { res } = run(files);
    expect(res.components).toHaveLength(12);
    expect(res.components.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const rank = (k: string) => KINDS.indexOf(k);
    const ranks = res.components.map((c) => rank(c.kind));
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(ofKind(res, 'database')).toEqual([]);
    expect(ofKind(res, 'client').map((c) => c.name)).toEqual(['Angular', 'Next.js', 'React', 'Svelte', 'Vue']);
    expect(ofKind(res, 'server').map((c) => c.name)).toEqual(['Express', 'Fastify', 'Koa', 'NestJS']);
    for (const e of res.edges) {
      expect(e.from).toBeLessThan(12);
      expect(e.to).toBeLessThan(12);
    }
  });

  // ---------------------------------------------------------------- AC-9
  it('AC-9 rule 2 starts only at the primary server (first server in order); rule 3 proxy -> client and server; no self-edges; sorted by (from, to)', () => {
    const { res } = run({
      'a/package.json': pkg({ fastify: '^5.0.0' }),
      'b/package.json': pkg({ '@nestjs/core': '^10.0.0' }),
      'fe/package.json': pkg({ react: '^18.0.0' }),
      'docker-compose.yml': 'services:\n  gw:\n    image: nginx\n  db:\n    image: postgres:16\n',
    });
    const names = edgeNames(res);
    expect(names).toContain('React->Fastify');
    expect(names).toContain('Fastify->PostgreSQL');
    expect(names).not.toContain('NestJS->PostgreSQL');
    expect(names).toEqual(expect.arrayContaining(['nginx->React', 'nginx->Fastify', 'nginx->NestJS']));
    expect(res.edges.every((e) => e.from !== e.to)).toBe(true);
    const keys = res.edges.map((e) => [e.from, e.to] as const);
    const sorted = [...keys].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    expect(keys).toEqual(sorted);
    expect(new Set(keys.map((k) => k.join(':'))).size).toBe(keys.length);
  });

  it('AC-9 the edge label is empty except the ORM name on the primary server -> database edge', () => {
    const { res } = run(COOKBOOK, COOKBOOK_RANKED);
    expect(res.edges.filter((e) => e.label !== '').map((e) => e.label)).toEqual(['Prisma']);
  });

  // ---------------------------------------------------------------- AC-10
  it('AC-10 every evidence id exists in facts.index, with 1..5 ids; compose components cite their service, others their manifest', () => {
    const { res, facts } = run(COOKBOOK, COOKBOOK_RANKED);
    for (const c of res.components) {
      expect(c.evidence.length).toBeGreaterThanOrEqual(1);
      expect(c.evidence.length).toBeLessThanOrEqual(5);
      for (const id of c.evidence) expect(facts.index.has(id), `missing ${id}`).toBe(true);
    }
    expect(named(res, 'PostgreSQL')!.evidence).toContain('service:db');
    expect(named(res, 'React')!.evidence).toContain('manifest:fe/package.json');
    // dep: ids exist only for ROOT dependencies, so a nested NestJS dependency is never cited as one
    expect(named(res, 'NestJS')!.evidence).not.toContain('dep:@nestjs/core');
  });

  it('AC-10 a component with no valid evidence id (the index knows none of its sources) is dropped', () => {
    const manifests: ManifestFile[] = [{ path: 'package.json', text: pkg({ react: '^18.0.0' }) }];
    const emptyFacts = buildFacts({ manifests: [], ranked: [], edges: [], endpointFacts: [], topDirs: [] });
    const res = detectComponents({ manifests, facts: emptyFacts, ranked: [] });
    expect(res.components).toEqual([]);
  });

  // ---------------------------------------------------------------- AC-11 / EC-24
  it('EC-24 (AC-11) the same manifests, facts and ranked files twice give identical components and edges', () => {
    const a = run(COOKBOOK, COOKBOOK_RANKED).res;
    const b = run(structuredClone(COOKBOOK), structuredClone(COOKBOOK_RANKED)).res;
    expect(a.components.length).toBeGreaterThan(0);
    expect(b).toEqual(a);
  });
});
