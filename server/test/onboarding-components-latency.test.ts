import { describe, it, expect } from 'vitest';
import { detectComponents } from '../src/modules/onboarding/domain/components.js';
import { buildSystemDiagram } from '../src/modules/onboarding/domain/diagram.js';
import { buildFacts } from '../src/modules/onboarding/domain/facts.js';
import type { ManifestFile, ScoredFile } from '../src/modules/onboarding/types.js';

/**
 * Spec: specs/onboarding-generator/system-diagram/spec.md NFR-2 (asserted through AC-1 and AC-14):
 * on the parent NFR-1 reference fixture (40 manifests of 32 KiB) `detectComponents` plus
 * `buildSystemDiagram` p95 <= 100 ms (20 runs after 2 warm-ups). Facts are built outside the timing.
 */
const SIZE = 32 * 1024;
const pad = (head: string, tail: string): string => {
  const filler = 'lorem ipsum dolor sit amet ';
  const room = SIZE - head.length - tail.length - 40;
  return `${head}${filler.repeat(Math.floor(room / filler.length))}${tail}`;
};

function fixture(): { manifests: ManifestFile[]; ranked: ScoredFile[] } {
  const manifests: ManifestFile[] = [];
  const pkgText = (deps: Record<string, string>): string =>
    pad(`{"name":"x","dependencies":${JSON.stringify(deps)},"description":"`, '"}');
  const frameworks = ['react', 'next', 'vue', '@angular/core', 'svelte', 'express', 'fastify', 'koa', '@nestjs/core'];
  manifests.push({ path: 'package.json', text: pkgText({ react: '^18.2.0', jsonwebtoken: '^9.0.0' }) });
  for (let i = 0; i < 20; i++) {
    manifests.push({ path: `pkgs/p${i}/package.json`, text: pkgText({ [frameworks[i % frameworks.length]!]: '^1.2.3' }) });
  }
  const services = ['postgres:16', 'redis:7', 'nginx', 'minio/minio', 'rabbitmq:3', 'mysql:8']
    .map((img, i) => `  s${i}:\n    image: ${img}\n    depends_on: [s${(i + 1) % 6}]`)
    .join('\n');
  manifests.push({ path: 'docker-compose.yml', text: pad(`services:\n${services}\n# `, '\n') });
  manifests.push({ path: '.env.example', text: pad('AWS_S3_BUCKET=x\nSES_REGION=y\nJWT_SECRET=z\n# ', '\n') });
  const others = ['README.md', 'Makefile', 'Dockerfile', 'pnpm-workspace.yaml', 'lerna.json', 'go.mod', 'Cargo.toml'];
  for (const p of others) manifests.push({ path: p, text: pad('# ', '\n') });
  let n = 0;
  while (manifests.length < 40) manifests.push({ path: `extra/e${n++}/package.json`, text: pkgText({ lodash: '^4.0.0' }) });
  const ranked: ScoredFile[] = Array.from({ length: 20 }, (_, i) => ({
    path: `pkgs/p${i}/src/index.ts`,
    pagerank: 0.1,
    hotness: 0,
    score: 0.1,
  }));
  return { manifests, ranked };
}

describe('detectComponents + buildSystemDiagram latency', () => {
  it('NFR-2 (AC-1, AC-14) p95 <= 100 ms on 40 manifests of 32 KiB, 20 runs after 2 warm-ups, and the result is non-trivial', () => {
    const { manifests, ranked } = fixture();
    expect(manifests).toHaveLength(40);
    expect(Math.min(...manifests.map((m) => m.text.length))).toBeGreaterThan(SIZE - 200);
    const facts = buildFacts({ manifests, ranked, edges: [], endpointFacts: [], topDirs: ['pkgs'] });
    const once = (): number => {
      const t0 = performance.now();
      const res = detectComponents({ manifests, facts, ranked });
      const source = buildSystemDiagram(res.components, res.edges);
      const dt = performance.now() - t0;
      expect(res.components.length).toBeGreaterThan(1);
      expect(source.startsWith('flowchart LR')).toBe(true);
      return dt;
    };
    once();
    once();
    const times = Array.from({ length: 20 }, once).sort((a, b) => a - b);
    const p95 = times[Math.ceil(0.95 * times.length) - 1]!;
    expect(p95).toBeLessThanOrEqual(100);
  });
});
