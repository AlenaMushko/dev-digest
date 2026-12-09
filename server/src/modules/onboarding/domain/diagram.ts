import type { EdgeRow } from '../../repo-intel/index.js';
import type { OnboardingComponent } from '@devdigest/shared';
import type { ComponentEdge, DetectedComponents, DiagramNode, ScoredFile } from '../types.js';

const MAX_NODES = 12;
const MAX_LABEL = 60;
const ROOT = '(root)';
const OTHER = 'other';

/** Allowlist `[A-Za-z0-9 _./()@-]`, other chars -> `_`, at most 60 chars (AC-18). */
export function sanitizeLabel(label: string): string {
  return [...label.replace(/[^A-Za-z0-9 _./()@-]/gu, '_')].slice(0, MAX_LABEL).join('');
}

function topDir(path: string): string {
  const i = path.indexOf('/');
  return i < 0 ? ROOT : path.slice(0, i);
}

/** Server-built Mermaid source (AC-18); only quoted, sanitized labels ever reach it. */
export function buildDiagram(
  ranked: ScoredFile[],
  edges: EdgeRow[],
  labels: Map<number, string>,
): { source: string; nodes: DiagramNode[] } | null {
  const sums = new Map<string, number>();
  for (const f of ranked) sums.set(topDir(f.path), (sums.get(topDir(f.path)) ?? 0) + f.score);
  if (sums.size === 0) return null;

  const order = [...sums.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dirIndex = new Map<string, number>();
  const nodes: DiagramNode[] = [];
  if (order.length <= MAX_NODES) {
    order.forEach(([dir, score], index) => {
      dirIndex.set(dir, index);
      nodes.push({ index, dir, score });
    });
  } else {
    const kept = order.slice(0, MAX_NODES - 1);
    kept.forEach(([dir, score], index) => {
      dirIndex.set(dir, index);
      nodes.push({ index, dir, score });
    });
    const otherIdx = MAX_NODES - 1;
    let otherScore = 0;
    for (const [dir, score] of order.slice(MAX_NODES - 1)) {
      dirIndex.set(dir, otherIdx);
      otherScore += score;
    }
    nodes.push({ index: otherIdx, dir: OTHER, score: otherScore });
  }

  const pairs = new Set<string>();
  for (const e of edges) {
    const a = dirIndex.get(topDir(e.from));
    const b = dirIndex.get(topDir(e.to));
    if (a === undefined || b === undefined || a === b) continue;
    pairs.add(`${a}:${b}`);
  }
  const edgeLines = [...pairs]
    .map((p) => p.split(':').map(Number) as [number, number])
    .sort((x, y) => x[0] - y[0] || x[1] - y[1])
    .map(([a, b]) => `  n${a} --> n${b}`);

  const nodeLines = nodes.map((n) => `  n${n.index}["${sanitizeLabel(labels.get(n.index) ?? n.dir)}"]`);
  return { source: ['flowchart TD', ...nodeLines, ...edgeLines].join('\n'), nodes };
}

const VERSION_RE = /^\d{1,4}(\.\d{1,4})?$/;
const MAX_EDGE_LABEL = 24;

function componentLabel(c: OnboardingComponent): string {
  const version = c.version !== null && VERSION_RE.test(c.version) ? ` ${c.version}` : '';
  return sanitizeLabel(`${c.name}${version}`);
}

/** Edge-label allowlist `[A-Za-z0-9 ._-]`, other chars -> `_`, at most 24 chars, blank -> ''. */
function sanitizeEdgeLabel(label: string): string {
  const cleaned = [...label.replace(/[^A-Za-z0-9 ._-]/gu, '_')].slice(0, MAX_EDGE_LABEL).join('');
  return cleaned.trim() === '' ? '' : cleaned;
}

/** Server-built system flowchart (AC-14/15): quoted sanitized labels only; node id `n<index>`. */
export function buildSystemDiagram(components: OnboardingComponent[], edges: ComponentEdge[]): string {
  const known = new Set(components.map((c) => c.index));
  const nodeLines = components.map((c) => `  n${c.index}["${componentLabel(c)}"]`);
  const edgeLines: string[] = [];
  for (const e of edges) {
    if (!known.has(e.from) || !known.has(e.to)) continue;
    const label = sanitizeEdgeLabel(e.label);
    edgeLines.push(label === '' ? `  n${e.from} --> n${e.to}` : `  n${e.from} -->|${label}| n${e.to}`);
  }
  return ['flowchart LR', ...nodeLines, ...edgeLines].join('\n');
}

/** System diagram only with >= 2 components and >= 1 valid edge (AC-16); else null. */
export function pickSystemDiagram(
  detected: DetectedComponents,
): { source: string; components: OnboardingComponent[] } | null {
  const { components, edges } = detected;
  if (components.length < 2) return null;
  const known = new Set(components.map((c) => c.index));
  if (!edges.some((e) => known.has(e.from) && known.has(e.to))) return null;
  return { source: buildSystemDiagram(components, edges), components };
}
