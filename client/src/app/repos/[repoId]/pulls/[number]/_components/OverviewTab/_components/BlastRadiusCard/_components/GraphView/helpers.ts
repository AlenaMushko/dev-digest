import type { BlastRadius } from "@devdigest/shared";

/** viewBox geometry (units, not px). The svg renders at width:100% with a min width, so text stays ≥ ~11px. */
export const GRAPH = {
  width: 720,
  nodeH: 30,
  gap: 10,
  pad: 12,
  colW: 200,
  colX: [12, 260, 508] as const,
  maxCallers: 12,
  maxTargets: 8,
  maxChars: 26,
} as const;

export type NodeKind = "caller" | "symbol" | "endpoint" | "cron" | "more";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** Shown text (shortened); the full text goes to <title>. */
  label: string;
  full: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface GraphEdge {
  from: string;
  to: string;
  /** What the edge says, for the text alternative. */
  kind: "call" | "impact";
}
export interface GraphLayout {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
  hiddenCallers: number;
  hiddenTargets: number;
}

export function shorten(text: string, max: number = GRAPH.maxChars): string {
  return text.length <= max ? text : `…${text.slice(text.length - (max - 1))}`;
}

/**
 * Honest layout (no invented edges): callers → changed symbol → affected endpoints/crons.
 * Callers really call the symbol; the index attributes endpoints/crons per SYMBOL (via its
 * caller files), not per individual caller, so they hang off the symbol. Deterministic:
 * follows the (already ordered) `downstream`; caps keep big PRs readable.
 */
export function layoutGraph(downstream: BlastRadius["downstream"]): GraphLayout {
  const { nodeH, gap, pad, colW, colX } = GRAPH;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const rowY = (i: number) => pad + i * (nodeH + gap);

  // Column 1: distinct callers (cap), column 2: symbols, column 3: distinct endpoints then crons (cap).
  const callerIds = new Map<string, GraphNode>();
  let hiddenCallers = 0;
  const symbolEdges: { caller: string; symbol: string }[] = [];
  for (const d of downstream) {
    for (const c of d.callers) {
      const id = `caller:${c.file}:${c.name}`;
      if (!callerIds.has(id)) {
        if (callerIds.size >= GRAPH.maxCallers) {
          hiddenCallers += 1;
          continue;
        }
        const full = `${c.file}:${c.line}`;
        callerIds.set(id, { id, kind: "caller", label: shorten(c.name || full), full: `${c.name} — ${full}`, x: colX[0], y: rowY(callerIds.size), w: colW, h: nodeH });
      }
      symbolEdges.push({ caller: id, symbol: `symbol:${d.symbol}` });
    }
  }
  const targets: { id: string; kind: "endpoint" | "cron"; text: string }[] = [];
  const seenTarget = new Set<string>();
  for (const d of downstream) {
    for (const e of d.endpoints_affected) {
      if (seenTarget.has(`e:${e}`)) continue;
      seenTarget.add(`e:${e}`);
      targets.push({ id: `endpoint:${e}`, kind: "endpoint", text: e });
    }
    for (const c of d.crons_affected) {
      if (seenTarget.has(`c:${c}`)) continue;
      seenTarget.add(`c:${c}`);
      targets.push({ id: `cron:${c}`, kind: "cron", text: c });
    }
  }
  const shownTargets = targets.slice(0, GRAPH.maxTargets);
  const hiddenTargets = targets.length - shownTargets.length;

  nodes.push(...callerIds.values());
  if (hiddenCallers > 0) {
    nodes.push({ id: "more:callers", kind: "more", label: String(hiddenCallers), full: String(hiddenCallers), x: colX[0], y: rowY(callerIds.size), w: colW, h: nodeH });
  }
  downstream.forEach((d, i) => {
    nodes.push({ id: `symbol:${d.symbol}`, kind: "symbol", label: shorten(`${d.symbol}()`), full: `${d.symbol}()`, x: colX[1], y: rowY(i), w: colW, h: nodeH });
  });
  shownTargets.forEach((tg, i) => {
    nodes.push({ id: tg.id, kind: tg.kind, label: shorten(tg.text), full: tg.text, x: colX[2], y: rowY(i), w: colW, h: nodeH });
  });
  if (hiddenTargets > 0) {
    nodes.push({ id: "more:targets", kind: "more", label: String(hiddenTargets), full: String(hiddenTargets), x: colX[2], y: rowY(shownTargets.length), w: colW, h: nodeH });
  }

  const seenEdge = new Set<string>();
  const addEdge = (from: string, to: string, kind: GraphEdge["kind"]) => {
    const key = `${from}>${to}`;
    if (seenEdge.has(key)) return;
    seenEdge.add(key);
    edges.push({ from, to, kind });
  };
  for (const e of symbolEdges) addEdge(e.caller, e.symbol, "call");
  const shownIds = new Set(shownTargets.map((x) => x.id));
  for (const d of downstream) {
    for (const e of d.endpoints_affected) if (shownIds.has(`endpoint:${e}`)) addEdge(`symbol:${d.symbol}`, `endpoint:${e}`, "impact");
    for (const c of d.crons_affected) if (shownIds.has(`cron:${c}`)) addEdge(`symbol:${d.symbol}`, `cron:${c}`, "impact");
  }

  const rows = Math.max(callerIds.size + (hiddenCallers > 0 ? 1 : 0), downstream.length, shownTargets.length + (hiddenTargets > 0 ? 1 : 0), 1);
  return { nodes, edges, width: GRAPH.width, height: rowY(rows) , hiddenCallers, hiddenTargets };
}

/** Cubic bezier path between the right edge of `a` and the left edge of `b`. */
export function edgePath(a: GraphNode, b: GraphNode): string {
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x;
  const y2 = b.y + b.h / 2;
  const mx = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
}
