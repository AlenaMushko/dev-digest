import { describe, it, expect } from 'vitest';
import { collectManifests, extraManifestDirs } from '../src/modules/onboarding/manifests.js';
import { MAX_FILES_READ } from '../src/modules/onboarding/constants.js';
import type { ManifestReader } from '../src/modules/onboarding/ports.js';
import type { ManifestFile } from '../src/modules/onboarding/types.js';

/**
 * Spec: specs/onboarding-generator/system-diagram/spec.md AC-12, AC-13, EC-12, EC-25.
 * `extraManifestDirs` is pure; `collectManifests` is exercised with a spy `ManifestReader`
 * through the same callback shape `generate.ts` uses.
 */
const compose = (name: string, builds: string[]): ManifestFile => ({
  path: name,
  text: ['services:', ...builds.flatMap((b, i) => [`  s${i}:`, `    build: ${b}`]), ''].join('\n'),
});

function spyReader(present: (rel: string) => boolean = () => true) {
  const attempts: string[] = [];
  const reader = {
    read: async (_root: string, rel: string) => {
      attempts.push(rel);
      return present(rel) ? { ok: true as const, text: rel.endsWith('.yml') ? 'services:\n' : '{}' } : { ok: false as const, reason: 'not_found' as const };
    },
  } as unknown as ManifestReader;
  return { reader, attempts };
}

describe('extraManifestDirs', () => {
  it('AC-12 returns at most 4 compose build contexts (path ascending) first, then at most 4 top dirs not already chosen or a context', () => {
    const root = [compose('docker-compose.yml', ['./svc-f', './svc-a', './svc-e', './svc-b', './svc-d', './svc-c'])];
    const dirs = extraManifestDirs(root, ['web', 'svc-a', 'pkgs', 'x', 'y', 'z'], ['pkgs']);
    expect(dirs).toEqual(['svc-a', 'svc-b', 'svc-c', 'svc-d', 'web', 'x', 'y', 'z']);
  });

  it.each(['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'])(
    'AC-12 reads build contexts from %s, in string and nested context form',
    (file) => {
      const root: ManifestFile[] = [
        {
          path: file,
          text: 'services:\n  a:\n    build: ./one\n  b:\n    build:\n      context: ./two\n      dockerfile: Dockerfile\n',
        },
      ];
      expect(extraManifestDirs(root, [], [])).toEqual(['one', 'two']);
    },
  );

  it('AC-12 without a compose file only the top dirs (not yet chosen) are returned; with nothing at all the result is empty', () => {
    expect(extraManifestDirs([], ['a', 'b', 'c'], ['b'])).toEqual(['a', 'c']);
    expect(extraManifestDirs([], [], [])).toEqual([]);
  });

  it('AC-13 never returns more than 8 directories and never a duplicate', () => {
    const root = [compose('docker-compose.yml', Array.from({ length: 12 }, (_, i) => `./c${String(i).padStart(2, '0')}`))];
    const dirs = extraManifestDirs(root, Array.from({ length: 12 }, (_, i) => `t${i}`), []);
    expect(dirs.length).toBeLessThanOrEqual(8);
    expect(new Set(dirs).size).toBe(dirs.length);
  });

  it('EC-12 (AC-13) an unsafe build context (../outside, /etc, quotes, brackets) is never returned; ./x is normalised to x and "." is skipped', () => {
    const root = [
      compose('docker-compose.yml', ['../outside', '/etc', '"ctx\\"]"', "'a]b'", './x', 'y/', '.', './', 'sub/../up']),
    ];
    const dirs = extraManifestDirs(root, [], []);
    expect(dirs).toEqual(expect.arrayContaining(['x', 'y']));
    expect(dirs).not.toContain('.');
    expect(dirs).not.toContain('');
    for (const d of dirs) {
      expect(d).toMatch(/^[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)*$/);
      expect(d.split('/')).not.toContain('..');
      expect(d.startsWith('/')).toBe(false);
    }
  });
});

describe('collectManifests with extra dirs', () => {
  const callback = (topDirs: string[], workspace: string[] = []) => (root: ManifestFile[]) => [
    ...workspace,
    ...extraManifestDirs(root, topDirs, workspace),
  ];

  it('AC-12 the extra package.json files are requested after the workspace dirs: contexts ascending, then top dirs', async () => {
    const compose = 'services:\n  a:\n    build: ./svc-b\n  b:\n    build: ./svc-a\n';
    const attempts: string[] = [];
    const reader = {
      read: async (_r: string, rel: string) => {
        attempts.push(rel);
        if (rel === 'docker-compose.yml') return { ok: true as const, text: compose };
        return { ok: false as const, reason: 'not_found' as const };
      },
    } as unknown as ManifestReader;
    await collectManifests(reader, '/clone', callback(['web', 'svc-a'], ['pkgs/core']));
    const pkgReads = attempts.filter((a) => a.endsWith('/package.json'));
    expect(pkgReads).toEqual(['pkgs/core/package.json', 'svc-a/package.json', 'svc-b/package.json', 'web/package.json']);
  });

  it('AC-13 successful reads stay <= 40 with 20 workspace dirs plus extras, and at most 8 extra attempts are added', async () => {
    const workspace = Array.from({ length: 20 }, (_, i) => `pkgs/w${String(i).padStart(2, '0')}`);
    const buildCtx = Array.from({ length: 6 }, (_, i) => `./ctx${i}`);
    const { reader, attempts } = spyReader();
    const baseline = spyReader();
    await collectManifests(baseline.reader, '/clone', () => workspace);
    const res = await collectManifests(reader, '/clone', (root) => {
      const withCompose = [...root.filter((m) => m.path !== 'docker-compose.yml'), compose('docker-compose.yml', buildCtx)];
      return [...workspace, ...extraManifestDirs(withCompose, ['t0', 't1', 't2', 't3', 't4', 't5'], workspace)];
    });
    expect(res.read.length).toBeLessThanOrEqual(MAX_FILES_READ);
    expect(attempts.length - baseline.attempts.length).toBeLessThanOrEqual(8);
  });

  it('AC-13 an unsafe compose build context is never requested through the reader', async () => {
    const compose = 'services:\n  a:\n    build: ../outside\n  b:\n    build: /etc\n  c:\n    build: ./ok\n';
    const attempts: string[] = [];
    const reader = {
      read: async (_r: string, rel: string) => {
        attempts.push(rel);
        return rel === 'docker-compose.yml'
          ? { ok: true as const, text: compose }
          : { ok: false as const, reason: 'not_found' as const };
      },
    } as unknown as ManifestReader;
    await collectManifests(reader, '/clone', callback([]));
    expect(attempts).toContain('ok/package.json');
    expect(attempts.filter((a) => a.includes('..') || a.startsWith('/'))).toEqual([]);
  });

  it('EC-25 (AC-13) extra dirs without a package.json are recorded as not_found in skipped (at most 8 extra) and never in read', async () => {
    const compose = 'services:\n  a:\n    build: ./gone1\n  b:\n    build: ./gone2\n';
    const reader = {
      read: async (_r: string, rel: string) =>
        rel === 'docker-compose.yml'
          ? { ok: true as const, text: compose }
          : { ok: false as const, reason: 'not_found' as const },
    } as unknown as ManifestReader;
    const res = await collectManifests(reader, '/clone', callback(['gone3']));
    const extraSkipped = res.skipped.filter((s) => /^(gone1|gone2|gone3)\/package\.json$/.test(s.path));
    expect(extraSkipped).toEqual(
      expect.arrayContaining([
        { path: 'gone1/package.json', reason: 'not_found' },
        { path: 'gone2/package.json', reason: 'not_found' },
        { path: 'gone3/package.json', reason: 'not_found' },
      ]),
    );
    expect(extraSkipped.length).toBeLessThanOrEqual(8);
    expect(res.read.some((m) => /^gone\d\//.test(m.path))).toBe(false);
  });
});
