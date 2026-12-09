import { describe, it, expect } from 'vitest';
import { buildDiagram, sanitizeLabel } from '../src/modules/onboarding/domain/diagram.js';
import type { ScoredFile } from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-18, AC-7 (diagram nodes), EC-25, EC-38. */

const scored = (path: string, score: number): ScoredFile => ({ path, pagerank: score, hotness: 0, score });

const NODE_LINE = /^\s*n(\d+)\["([A-Za-z0-9 _./()@-]{0,60})"\]\s*;?\s*$/;
const EDGE_RE = /\bn(\d+)\s*-->(?:\|[^|\n]*\|)?\s*n(\d+)\b/g;

function parse(source: string) {
  const nodes = new Map<number, string>();
  const edges: [number, number][] = [];
  for (const line of source.split('\n')) {
    const m = NODE_LINE.exec(line);
    if (m) nodes.set(Number(m[1]), m[2]!);
  }
  for (const m of source.matchAll(EDGE_RE)) edges.push([Number(m[1]), Number(m[2])]);
  return { nodes, edges };
}

/** Every non-empty line is the header, a safe quoted node line, or an edge line. */
function expectOnlySafeLines(source: string) {
  const lines = source.split('\n').map((l) => l.trim()).filter(Boolean);
  expect(lines[0]).toMatch(/^(flowchart|graph)\b/);
  for (const line of lines.slice(1)) {
    const isNode = NODE_LINE.test(line);
    const isEdge = /^n\d+\s*-->(?:\|[^|\n]*\|)?\s*n\d+\s*;?$/.test(line);
    expect(isNode || isEdge, `unsafe line: ${line}`).toBe(true);
  }
}

describe('buildDiagram', () => {
  const ranked = [
    scored('api/routes.ts', 0.5),
    scored('api/auth.ts', 0.3),
    scored('db/pool.ts', 0.4),
    scored('web/page.ts', 0.1),
    scored('index.ts', 0.05),
  ];

  it('AC-18 nodes are top-level directories (root files as (root)), ids n0.., every label quoted, source starts with a flowchart header', () => {
    const res = buildDiagram(ranked, [], new Map())!;
    expect(res).not.toBeNull();
    expectOnlySafeLines(res.source);
    const dirs = res.nodes.map((n) => n.dir).sort();
    expect(dirs).toEqual(['(root)', 'api', 'db', 'web']);
    const { nodes } = parse(res.source);
    expect(nodes.size).toBe(4);
    for (const n of res.nodes) expect(nodes.get(n.index)).toBe(n.dir);
    expect([...nodes.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });

  it('AC-18 nodes are ordered by descending summed score', () => {
    const res = buildDiagram(ranked, [], new Map())!;
    const byIndex = [...res.nodes].sort((a, b) => a.index - b.index);
    // api = 0.8, db = 0.4, web = 0.1, (root) = 0.05
    expect(byIndex.map((n) => n.dir)).toEqual(['api', 'db', 'web', '(root)']);
    expect(byIndex[0]!.score).toBeCloseTo(0.8, 10);
  });

  it('AC-18 edges are directed importer -> imported, aggregated, between existing nodes only, no self-edges', () => {
    const res = buildDiagram(
      ranked,
      [
        { from: 'api/routes.ts', to: 'db/pool.ts' },
        { from: 'api/auth.ts', to: 'db/pool.ts' }, // same dir pair: aggregated
        { from: 'api/routes.ts', to: 'api/auth.ts' }, // self edge
        { from: 'web/page.ts', to: 'api/routes.ts' },
        { from: 'api/routes.ts', to: 'vendor/outside.ts' }, // vendor has no node
      ],
      new Map(),
    )!;
    const { edges } = parse(res.source);
    const byIdx = new Map(res.nodes.map((n) => [n.index, n.dir]));
    const named = edges.map(([a, b]) => `${byIdx.get(a)}->${byIdx.get(b)}`).sort();
    expect(named).toEqual(['api->db', 'web->api']);
  });

  it('AC-18 uses a model label (keyed by node index) and sanitizes it; otherwise the directory name', () => {
    const base = buildDiagram(ranked, [], new Map())!;
    const apiIdx = base.nodes.find((n) => n.dir === 'api')!.index;
    const res = buildDiagram(
      ranked,
      [],
      new Map([[apiIdx, 'Public API <b>v2</b>']]),
    )!;
    const { nodes } = parse(res.source);
    expect(nodes.get(apiIdx)).toBe('Public API _b_v2_/b_');
    const dbIdx = res.nodes.find((n) => n.dir === 'db')!.index;
    expect(nodes.get(dbIdx)).toBe('db');
  });

  it('AC-18 more than 12 directories: the top 11 by score plus an "other" node, ids stay n0..n11', () => {
    const many: ScoredFile[] = Array.from({ length: 15 }, (_, i) =>
      scored(`dir${String(i).padStart(2, '0')}/f.ts`, 1 - i / 100),
    );
    const res = buildDiagram(many, [], new Map())!;
    expect(res.nodes.length).toBe(12);
    const other = res.nodes.find((n) => n.dir === 'other')!;
    expect(other).toBeDefined();
    const kept = res.nodes.filter((n) => n.dir !== 'other').map((n) => n.dir);
    expect(kept.sort()).toEqual(Array.from({ length: 11 }, (_, i) => `dir${String(i).padStart(2, '0')}`));
    const { nodes } = parse(res.source);
    expect(Math.max(...nodes.keys())).toBeLessThanOrEqual(11);
    expect(nodes.size).toBe(12);
  });

  it('AC-18 edges into merged directories connect to the "other" node', () => {
    const many: ScoredFile[] = Array.from({ length: 14 }, (_, i) =>
      scored(`dir${String(i).padStart(2, '0')}/f.ts`, 1 - i / 100),
    );
    const res = buildDiagram(many, [{ from: 'dir00/f.ts', to: 'dir13/f.ts' }], new Map())!;
    const { edges } = parse(res.source);
    const byIdx = new Map(res.nodes.map((n) => [n.index, n.dir]));
    expect(edges.map(([a, b]) => `${byIdx.get(a)}->${byIdx.get(b)}`)).toEqual(['dir00->other']);
  });

  it('AC-18 an 80-character model label is cut to at most 60 characters', () => {
    const idx = buildDiagram(ranked, [], new Map())!.nodes[0]!.index;
    const res = buildDiagram(ranked, [], new Map([[idx, 'L'.repeat(80)]]))!;
    expect(parse(res.source).nodes.get(idx)!.length).toBeLessThanOrEqual(60);
  });

  it('AC-18 returns null when there are no nodes', () => {
    expect(buildDiagram([], [], new Map())).toBeNull();
  });

  it('AC-7 the same inputs twice give an identical diagram (source and nodes)', () => {
    const edges = [{ from: 'api/routes.ts', to: 'db/pool.ts' }];
    expect(buildDiagram(ranked, edges, new Map())).toEqual(buildDiagram([...ranked], [...edges], new Map()));
  });

  it('EC-25 (AC-18) Mermaid-special characters in directory names and model labels are stripped: every source line stays a safe node or edge', () => {
    const hostile: ScoredFile[] = [
      scored('we"ird[dir]/a.ts', 0.9),
      scored('<script>alert(1)</script>/b.ts', 0.8),
      scored('ok/c.ts', 0.7),
    ];
    const res = buildDiagram(
      hostile,
      [{ from: 'ok/c.ts', to: 'we"ird[dir]/a.ts' }],
      new Map([[2, '"]\n  click n0 call alert()\n  n9["x']]),
    )!;
    expectOnlySafeLines(res.source);
    expect(res.source).not.toMatch(/<|%%/);
    expect(res.source.match(/"/g)!.length % 2).toBe(0);
  });

  it('EC-38 (AC-18) directories "a-b" and "a_b" (and names that sanitize to the same label) stay distinct nodes with distinct ids', () => {
    const res = buildDiagram(
      [scored('a-b/x.ts', 0.5), scored('a_b/x.ts', 0.4), scored('x"]/x.ts', 0.3), scored('x__/x.ts', 0.2)],
      [{ from: 'a-b/x.ts', to: 'a_b/x.ts' }, { from: 'x"]/x.ts', to: 'x__/x.ts' }],
      new Map(),
    )!;
    expect(res.nodes.length).toBe(4);
    expect(new Set(res.nodes.map((n) => n.index)).size).toBe(4);
    const { nodes, edges } = parse(res.source);
    expect(nodes.size).toBe(4);
    const idOf = (dir: string) => res.nodes.find((n) => n.dir === dir)!.index;
    expect(nodes.get(idOf('a-b'))).toBe('a-b');
    expect(nodes.get(idOf('a_b'))).toBe('a_b');
    expect(edges).toContainEqual([idOf('a-b'), idOf('a_b')]);
    expect(edges).toContainEqual([idOf('x"]'), idOf('x__')]);
    expectOnlySafeLines(res.source);
  });
});

describe('sanitizeLabel', () => {
  it('AC-18 keeps the allowlist [A-Za-z0-9 _./()@-] unchanged', () => {
    expect(sanitizeLabel('src/utils (v2)@x-y.z_1')).toBe('src/utils (v2)@x-y.z_1');
  });

  it('EC-38 (AC-18) a name containing "] has both characters replaced by _', () => {
    expect(sanitizeLabel('a"]b')).toBe('a__b');
  });

  it('EC-25 (AC-18) replaces quotes, brackets, angle brackets, semicolons, backticks, newlines and non-ASCII with _', () => {
    const out = sanitizeLabel('x"[y]<z>;`\né中');
    expect(out).toMatch(/^[A-Za-z0-9 _./()@-]*$/);
    expect(out).toBe('x__y__z____' + '__');
  });

  it('AC-18 cuts to at most 60 characters', () => {
    expect(sanitizeLabel('a'.repeat(80)).length).toBe(60);
  });
});
