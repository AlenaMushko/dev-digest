import React from "react";
import { useTranslations } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import { edgePath, layoutGraph, type GraphNode } from "./helpers";
import { s } from "../../styles";

/**
 * Own inline SVG (no graph library). Scales with the container (viewBox + width:100%) and scrolls
 * horizontally below a minimum width so text stays readable. Colour is never the only cue: node
 * shape/border differ per kind, there is a legend, every node has a full-text <title>, and a
 * visually hidden list spells out every connection for screen readers.
 */
export function GraphView({ downstream }: { downstream: BlastRadius["downstream"] }) {
  const t = useTranslations("blast");
  if (downstream.length === 0) return <div style={s.hint}>{t("graph.empty")}</div>;

  const g = layoutGraph(downstream);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const text = (n: GraphNode) => (n.kind === "more" ? t("graph.more", { count: n.label }) : n.label);

  return (
    <div data-testid="blast-graph">
      <div style={s.graphScroll}>
        <svg
          role="img"
          aria-label={t("graph.ariaLabel")}
          viewBox={`0 0 ${g.width} ${g.height}`}
          style={{ ...s.graphSvg, aspectRatio: `${g.width} / ${g.height}` }}
        >
          <g fill="none" stroke="var(--border)" strokeWidth={1.5}>
            {g.edges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              return a && b ? <path key={`${e.from}>${e.to}`} d={edgePath(a, b)} strokeDasharray={e.kind === "impact" ? "4 3" : undefined} /> : null;
            })}
          </g>
          {g.nodes.map((n) => (
            <g key={n.id} data-kind={n.kind}>
              <title>{n.kind === "more" ? t("graph.more", { count: n.label }) : n.full}</title>
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={n.kind === "endpoint" || n.kind === "cron" ? n.h / 2 : 5}
                fill="var(--bg-hover)"
                stroke={n.kind === "symbol" ? "var(--accent-text)" : "var(--border)"}
                strokeWidth={n.kind === "symbol" ? 2 : 1}
                strokeDasharray={n.kind === "cron" || n.kind === "more" ? "4 3" : undefined}
              />
              <text x={n.x + n.w / 2} y={n.y + n.h / 2} textAnchor="middle" dominantBaseline="central" fontSize={13} fill="var(--text-primary)" fontFamily="var(--font-mono, ui-monospace, monospace)">
                {text(n)}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <div style={s.legend}>
        <span>▭ {t("legend.callers")}</span>
        <span>▭ (bold) {t("legend.symbols")}</span>
        <span>⬭ {t("legend.endpoints")}</span>
        <span>⬭ (dashed) {t("legend.crons")}</span>
      </div>
      <ul style={s.srOnly} aria-label={t("graph.edgesTitle")}>
        {g.edges.map((e) => {
          const a = byId.get(e.from);
          const b = byId.get(e.to);
          if (!a || !b) return null;
          return (
            <li key={`${e.from}>${e.to}`}>
              {e.kind === "call" ? t("graph.edgeCall", { caller: a.full, symbol: b.full }) : t("graph.edgeImpact", { symbol: a.full, target: b.full })}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
