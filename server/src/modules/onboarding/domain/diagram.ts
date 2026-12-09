import type { EdgeRow } from '../../repo-intel/types.js';
import type { DiagramNode, ScoredFile } from '../types.js';

/** Server-built Mermaid source (AC-18). Stub, implemented in T8. */
export function buildDiagram(
  _ranked: ScoredFile[],
  _edges: EdgeRow[],
  _labels: Map<number, string>,
): { source: string; nodes: DiagramNode[] } | null {
  throw new Error('NOT_IMPLEMENTED');
}

/** Allowlist `[A-Za-z0-9 _./()@-]`, other chars -> `_`, at most 60 chars (AC-18). Stub. */
export function sanitizeLabel(_label: string): string {
  throw new Error('NOT_IMPLEMENTED');
}
