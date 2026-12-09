import { describe, it, expect } from 'vitest';
import { buildSystemDiagram, pickSystemDiagram } from '../src/modules/onboarding/domain/diagram.js';
import type { ComponentEdge, DetectedComponents } from '../src/modules/onboarding/types.js';
import type { OnboardingComponent } from '@devdigest/shared';

/**
 * Spec: specs/onboarding-generator/system-diagram/spec.md AC-14, AC-15, AC-16, AC-21, EC-9, EC-16.
 * Line shapes are the locked regexes of server/test/onboarding-diagram.test.ts.
 */
const NODE_LINE = /^\s*n(\d+)\["([A-Za-z0-9 _./()@-]{0,60})"\]\s*;?\s*$/;
const EDGE_LINE = /^n\d+\s*-->(?:\|[^|\n]*\|)?\s*n\d+\s*;?$/;

const comp = (
  index: number,
  kind: OnboardingComponent['kind'],
  name: string,
  version: string | null = null,
): OnboardingComponent => ({ index, kind, name, version, evidence: ['manifest:package.json'] });

const COMPONENTS: OnboardingComponent[] = [
  comp(0, 'client', 'React', '18'),
  comp(1, 'server', 'NestJS', '10'),
  comp(2, 'database', 'PostgreSQL', '16'),
  comp(3, 'storage', 'AWS S3'),
];
const EDGES: ComponentEdge[] = [
  { from: 0, to: 1, label: '' },
  { from: 1, to: 2, label: 'Prisma' },
  { from: 1, to: 3, label: '' },
];

const linesOf = (source: string) => source.split('\n').map((l) => l.trim()).filter(Boolean);

function expectOnlySafeLines(source: string) {
  const lines = linesOf(source);
  expect(lines[0]).toBe('flowchart LR');
  for (const line of lines.slice(1)) {
    expect(NODE_LINE.test(line) || EDGE_LINE.test(line), `unsafe line: ${line}`).toBe(true);
  }
}

describe('buildSystemDiagram', () => {
  it('AC-14 emits the flowchart LR header, one quoted-rectangle line per component, then one line per edge', () => {
    const lines = linesOf(buildSystemDiagram(COMPONENTS, EDGES));
    expect(lines).toEqual([
      'flowchart LR',
      'n0["React 18"]',
      'n1["NestJS 10"]',
      'n2["PostgreSQL 16"]',
      'n3["AWS S3"]',
      'n0 --> n1',
      'n1 -->|Prisma| n2',
      'n1 --> n3',
    ]);
  });

  it('AC-14 every line matches the locked node/edge regexes and no forbidden construct is emitted', () => {
    const source = buildSystemDiagram(COMPONENTS, EDGES);
    expectOnlySafeLines(source);
    for (const word of ['classDef', 'class ', 'style', 'click', 'subgraph', ':::', '%%']) {
      expect(source).not.toContain(word);
    }
    expect(source).not.toMatch(/\[\[|\(\(|\{\{|\[\(|\[\//);
  });

  it('AC-14 the same input twice gives the identical source', () => {
    expect(buildSystemDiagram(COMPONENTS, EDGES)).toBe(buildSystemDiagram([...COMPONENTS], [...EDGES]));
  });

  it('AC-15 a version is shown only when it matches ^\\d{1,4}(\\.\\d{1,4})?$; hostile or over-long versions are omitted', () => {
    const source = buildSystemDiagram(
      [
        comp(0, 'client', 'React', '18.2'),
        comp(1, 'server', 'NestJS', '"]x'),
        comp(2, 'database', 'PostgreSQL', '12345'),
        comp(3, 'cache', 'Redis', '7 click n0'),
        comp(4, 'queue', 'BullMQ', 'latest'),
      ],
      [],
    );
    expectOnlySafeLines(source);
    const labels = new Map<number, string>();
    for (const l of linesOf(source)) {
      const m = NODE_LINE.exec(l);
      if (m) labels.set(Number(m[1]), m[2]!);
    }
    expect(labels.get(0)).toBe('React 18.2');
    expect(labels.get(1)).toBe('NestJS');
    expect(labels.get(2)).toBe('PostgreSQL');
    expect(labels.get(3)).toBe('Redis');
    expect(labels.get(4)).toBe('BullMQ');
  });

  it('AC-15 a node label is sanitized (allowlist) and at most 60 characters', () => {
    const source = buildSystemDiagram(
      [comp(0, 'client', `${'A'.repeat(58)}"]`, '16'), comp(1, 'server', 'x"]; <b>y</b>')],
      [{ from: 0, to: 1, label: '' }],
    );
    expectOnlySafeLines(source);
    for (const l of linesOf(source)) {
      const m = NODE_LINE.exec(l);
      if (m) expect(m[2]!.length).toBeLessThanOrEqual(60);
    }
    expect(source).not.toContain('<');
  });

  it('AC-15 an edge label passes the allowlist [A-Za-z0-9 ._-] and is cut to 24 characters; an empty label emits no pipes', () => {
    const long = 'Prisma'.repeat(10);
    const source = buildSystemDiagram(COMPONENTS.slice(0, 3), [
      { from: 0, to: 1, label: '' },
      { from: 1, to: 2, label: long },
      { from: 0, to: 2, label: 'a"]|<b>; click n0' },
    ]);
    expectOnlySafeLines(source);
    const edgeLines = linesOf(source).filter((l) => EDGE_LINE.test(l));
    expect(edgeLines).toHaveLength(3);
    expect(edgeLines[0]).toBe('n0 --> n1');
    for (const l of edgeLines.slice(1)) {
      const label = /\|([^|]*)\|/.exec(l)![1]!;
      expect(label).toMatch(/^[A-Za-z0-9 ._-]{1,24}$/);
    }
    expect(edgeLines[1]).toBe(`n1 -->|${long.slice(0, 24)}| n2`);
  });

  it('EC-16 (AC-17, AC-15) a hostile component name stays inside one quoted label: every line is a safe node or edge and quotes balance', () => {
    const source = buildSystemDiagram(
      [comp(0, 'client', 'x"]; click n0 call alert(1)'), comp(1, 'server', 'NestJS', '10')],
      [{ from: 0, to: 1, label: '' }],
    );
    expectOnlySafeLines(source);
    expect(source.match(/"/g)!.length % 2).toBe(0);
    expect(linesOf(source).filter((l) => NODE_LINE.test(l))).toHaveLength(2);
  });
});

describe('pickSystemDiagram', () => {
  const detected = (components: OnboardingComponent[], edges: ComponentEdge[]): DetectedComponents => ({
    components,
    edges,
  });

  it('AC-16 returns null for 0 components, for 1 component, and for 2 components without an edge', () => {
    expect(pickSystemDiagram(detected([], []))).toBeNull();
    expect(pickSystemDiagram(detected([comp(0, 'client', 'React', '18')], []))).toBeNull();
    expect(pickSystemDiagram(detected(COMPONENTS.slice(0, 2), []))).toBeNull();
  });

  it('EC-9 (AC-16, AC-21) Redis + PostgreSQL without a server (components but no edge) gives null, so the directory diagram is used and no components are stored', () => {
    expect(
      pickSystemDiagram(detected([comp(0, 'database', 'PostgreSQL', '16'), comp(1, 'cache', 'Redis', '7')], [])),
    ).toBeNull();
  });

  it('AC-16 with at least 2 components and 1 edge returns the system source and the components unchanged', () => {
    const picked = pickSystemDiagram(detected(COMPONENTS, EDGES));
    expect(picked).not.toBeNull();
    expect(picked!.source).toBe(buildSystemDiagram(COMPONENTS, EDGES));
    expect(picked!.source.startsWith('flowchart LR')).toBe(true);
    expect(picked!.components).toEqual(COMPONENTS);
  });

  it('AC-21 every components[i].index is the node id nI of the same component in the diagram source', () => {
    const picked = pickSystemDiagram(detected(COMPONENTS, EDGES))!;
    const lines = linesOf(picked.source);
    for (const c of picked.components) {
      const label = c.version === null ? c.name : `${c.name} ${c.version}`;
      expect(lines).toContain(`n${c.index}["${label}"]`);
    }
  });
});
