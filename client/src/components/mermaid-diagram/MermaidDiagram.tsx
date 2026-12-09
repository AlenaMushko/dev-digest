"use client";

import React from "react";

let seq = 0;

/** Mermaid diagrams must start with a known graph keyword. Anything else
 *  (prose, JSON like {"type":"Buffer"...}, empty) is not a diagram → skip. */
const MERMAID_RE =
  /^\s*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|mindmap|timeline|gitGraph|quadrantChart|requirementDiagram|C4Context)\b/;

function looksLikeMermaid(src: string): boolean {
  return MERMAID_RE.test(src.trim());
}

/**
 * Renders a mermaid diagram string to inline SVG. mermaid is imported lazily
 * (client-only). We VALIDATE with mermaid.parse({suppressErrors}) before
 * rendering — mermaid otherwise injects a "Syntax error" bomb graphic into the
 * DOM on bad input instead of throwing. Junk/unparseable input renders nothing.
 */
const NEON_CSS = `
.dd-mermaid-interactive .node, .dd-mermaid-interactive .flowchart-link { transition: opacity .15s, filter .15s; }
.dd-mermaid-interactive .node { cursor: pointer; }
.dd-mermaid-interactive.dd-active .node:not(.dd-hl), .dd-mermaid-interactive.dd-active .flowchart-link:not(.dd-hl) { opacity: .2; }
.dd-mermaid-interactive .node.dd-hl rect, .dd-mermaid-interactive .node.dd-hl polygon, .dd-mermaid-interactive .node.dd-hl circle { stroke: var(--accent) !important; stroke-width: 2px !important; }
.dd-mermaid-interactive .node.dd-hl, .dd-mermaid-interactive .flowchart-link.dd-hl { filter: drop-shadow(0 0 6px var(--accent)) drop-shadow(0 0 14px var(--accent)); }
.dd-mermaid-interactive .flowchart-link.dd-hl { stroke: var(--accent) !important; stroke-width: 2.5px !important; opacity: 1; }
`;

const nodeKey = (el: Element) => /^flowchart-(.+)-\d+$/.exec(el.id)?.[1] ?? null;
const edgeEnds = (el: Element) => {
  const cls = [...el.classList];
  return [cls.find((c) => c.startsWith("LS-"))?.slice(3), cls.find((c) => c.startsWith("LE-"))?.slice(3)];
};

/** Hover a node or an edge → it, its edges and its neighbours glow, the rest dims (flowchart only). */
function attachHover(root: HTMLElement, onNodeClick?: (label: string) => void): () => void {
  const nodes = [...root.querySelectorAll<SVGGElement>("g.node")];
  const edges = [...root.querySelectorAll<SVGPathElement>("path.flowchart-link")];
  const clear = () => {
    root.classList.remove("dd-active");
    for (const el of [...nodes, ...edges]) el.classList.remove("dd-hl");
  };
  const light = (keys: Set<string>, edgeSet: SVGPathElement[]) => {
    root.classList.add("dd-active");
    for (const n of nodes) if (keys.has(nodeKey(n) ?? "")) n.classList.add("dd-hl");
    for (const e of edgeSet) e.classList.add("dd-hl");
  };
  const over = (ev: Event) => {
    clear();
    const target = ev.target as Element;
    const node = target.closest("g.node");
    if (node) {
      const key = nodeKey(node);
      if (!key) return;
      const related = edges.filter((e) => edgeEnds(e).includes(key));
      const keys = new Set([key, ...related.flatMap((e) => edgeEnds(e).filter((k): k is string => !!k))]);
      light(keys, related);
      return;
    }
    const edge = target.closest("path.flowchart-link") as SVGPathElement | null;
    if (edge) light(new Set(edgeEnds(edge).filter((k): k is string => !!k)), [edge]);
  };
  const click = (ev: Event) => {
    const node = (ev.target as Element).closest("g.node");
    const label = node?.textContent?.trim();
    if (label) onNodeClick?.(label);
  };
  root.addEventListener("mouseover", over);
  root.addEventListener("mouseleave", clear);
  if (onNodeClick) root.addEventListener("click", click);
  return () => {
    root.removeEventListener("click", click);
    root.removeEventListener("mouseover", over);
    root.removeEventListener("mouseleave", clear);
  };
}

export function MermaidDiagram({
  chart,
  interactive = false,
  onNodeClick,
}: {
  chart: string;
  interactive?: boolean;
  /** Interactive flowcharts only: called with the clicked node's label. */
  onNodeClick?: (label: string) => void;
}) {
  const clickRef = React.useRef(onNodeClick);
  clickRef.current = onNodeClick;
  const ref = React.useRef<HTMLDivElement>(null);
  const [state, setState] = React.useState<"pending" | "ok" | "invalid">("pending");

  React.useEffect(() => {
    let cancelled = false;
    let detach: (() => void) | null = null;
    const src = (chart ?? "").trim();
    if (!looksLikeMermaid(src)) {
      setState("invalid");
      return;
    }
    setState("pending");
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
        // parse first; suppressErrors → returns false (no throw, no DOM bomb).
        const valid = await mermaid.parse(src, { suppressErrors: true });
        if (cancelled) return;
        if (!valid) {
          setState("invalid");
          return;
        }
        const { svg } = await mermaid.render(`dd-mermaid-${seq++}`, src);
        if (cancelled) return;
        if (ref.current) {
          ref.current.innerHTML = svg;
          detach = interactive ? attachHover(ref.current, clickRef.current ? (l) => clickRef.current?.(l) : undefined) : null;
        }
        setState("ok");
      } catch {
        if (!cancelled) setState("invalid");
      }
    })();
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [chart, interactive]);

  // Not a (valid) diagram → render nothing rather than a broken box.
  if (state === "invalid") return null;

  return (
    <>
      {interactive ? <style>{NEON_CSS}</style> : null}
      <div
      ref={ref}
      className={interactive ? "dd-mermaid-interactive" : undefined}
      style={{
        display: state === "ok" ? "flex" : "none",
        justifyContent: "center",
        background: "var(--bg-elevated)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: 12,
        overflowX: "auto",
      }}
    />
    </>
  );
}

export default MermaidDiagram;
