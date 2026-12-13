"use client";

import { useTranslations } from "next-intl";
import type { EvalTrendPoint } from "@devdigest/shared";
import { METRIC_COLOR, type EvalMetricKey } from "../metricColors";
import { pct } from "../format";
import { segments, seriesOf, toPath } from "./helpers";

export interface MetricTrendChartProps {
  /** Chronological trend points as served by the dashboard API (already filtered for comparability). */
  points: EvalTrendPoint[];
}

const W = 720;
const H = 230;
const M = { top: 12, right: 20, bottom: 30, left: 42 };
const TICKS = [0, 0.25, 0.5, 0.75, 1];
const KEYS: EvalMetricKey[] = ["recall", "precision", "grounding_pass_rate"];
// Different dot radii keep a metric visible when two lines coincide.
const RADIUS: Record<EvalMetricKey, number> = { recall: 4.5, precision: 3.5, grounding_pass_rate: 2.5 };

/** One combined 0–100 % line chart (inline SVG): recall, precision, grounding pass rate over runs. */
export function MetricTrendChart({ points }: MetricTrendChartProps): React.ReactElement {
  const t = useTranslations("eval");
  const label: Record<EvalMetricKey, string> = {
    recall: t("metrics.recall"),
    precision: t("metrics.precision"),
    grounding_pass_rate: t("metrics.grounding"),
  };
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const n = points.length;
  const x = (i: number) => M.left + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => M.top + (1 - Math.min(1, Math.max(0, v))) * ih;
  // Thin the x labels when many runs would collide.
  const step = Math.max(1, Math.ceil(n / 8));

  return (
    <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: 9, padding: "14px 16px" }}>
      <ul aria-label={t("trend.legend")} style={{ display: "flex", gap: 16, flexWrap: "wrap", justifyContent: "flex-end", listStyle: "none", margin: 0, padding: 0, fontSize: 12, color: "var(--text-secondary)" }}>
        {KEYS.map((k) => (
          <li key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span aria-hidden style={{ width: 14, height: 2, background: METRIC_COLOR[k], display: "inline-block" }} />
            {label[k]}
          </li>
        ))}
      </ul>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={t("trend.aria", { runs: n })}
        style={{ display: "block", maxHeight: 260 }}
      >
        {TICKS.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={1} />
            <text x={M.left - 8} y={y(v)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill="var(--text-muted)">
              {Math.round(v * 100)}%
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          i % step === 0 || i === n - 1 ? (
            <text key={p.run_id} x={x(i)} y={H - 10} textAnchor="middle" fontSize={11} fill="var(--text-muted)">
              {`v${p.agent_version}`}
            </text>
          ) : null,
        )}
        {KEYS.map((k) => {
          const segs = segments(seriesOf(points, k), x, y);
          return (
            <g key={k} data-metric={k} fill={METRIC_COLOR[k]} stroke={METRIC_COLOR[k]}>
              {segs.map((s, i) =>
                s.length > 1 ? <path key={i} d={toPath(s)} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /> : null,
              )}
              {segs.flat().map((pt, i) => (
                <circle key={i} cx={pt.x} cy={pt.y} r={RADIUS[k]} stroke="none">
                  <title>{`${label[k]}: ${pct(pt.v)}%`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      {n === 1 && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6 }}>{t("dashboard.trendEmpty")}</div>}
    </div>
  );
}
