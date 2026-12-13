"use client";

import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { EvalDeltaReason, EvalMetricDeltas, EvalRunSummary } from "@devdigest/shared";
import { Sparkline } from "../Sparkline";
import { pct, points } from "../format";
import { METRIC_COLOR } from "../metricColors";

export interface EvalMetricCardsProps {
  current: EvalRunSummary | null;
  delta: EvalMetricDeltas | null;
  deltaReason?: EvalDeltaReason | null;
  /** Dashboard variant: no "Traces passed" card. */
  hideTraces?: boolean;
  /** Optional per-metric history for the card sparklines. */
  trend?: Partial<Record<"recall" | "precision" | "grounding_pass_rate", (number | null)[]>>;
}

const s = {
  row: { display: "flex", gap: 12, flexWrap: "wrap" } as const,
  card: {
    flex: "1 1 150px",
    background: "var(--bg-elevated)",
    border: "1px solid var(--border)",
    borderRadius: 9,
    padding: "16px 18px",
    minWidth: 150,
  } as const,
  label: { fontSize: 11, fontWeight: 600, color: "var(--text-muted)", letterSpacing: "0.04em", textTransform: "uppercase" } as const,
  value: { fontSize: 34, fontWeight: 700, marginTop: 8, display: "flex", alignItems: "baseline", gap: 2 } as const,
  dot: { display: "inline-block", width: 8, height: 8, borderRadius: 99, marginRight: 6 } as const,
  unit: { fontSize: 14, fontWeight: 500, color: "var(--text-muted)" } as const,
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 6, minHeight: 24 } as const,
  note: { fontSize: 12, color: "var(--text-muted)", marginTop: 10 } as const,
};

/** Delta with icon + text (never colour alone); "—" when there is no comparable run (AC-50). */
function Delta({ value }: { value: number | null | undefined }) {
  const t = useTranslations("eval");
  const p = points(value);
  if (p === null) return <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{t("metrics.none")}</span>;
  if (p === 0) return <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{t("delta.flat")}</span>;
  const up = p > 0;
  const I = up ? Icon.ArrowUp : Icon.ArrowDown;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: up ? "var(--ok)" : "var(--crit)" }}>
      <I size={12} />
      {t(up ? "delta.up" : "delta.down", { points: Math.abs(p) })}
    </span>
  );
}

export function EvalMetricCards({ current, delta, deltaReason, hideTraces, trend }: EvalMetricCardsProps): React.ReactElement {
  const t = useTranslations("eval");
  const metrics = [
    { key: "recall", label: t("metrics.recall") },
    { key: "precision", label: t("metrics.precision") },
    { key: "grounding_pass_rate", label: t("metrics.grounding") },
  ] as const;
  return (
    <div>
      <div style={s.row}>
        {metrics.map((m) => {
          const v = pct(current?.[m.key]);
          return (
            <div key={m.key} style={s.card}>
              <div style={s.label}>
                <span aria-hidden style={{ ...s.dot, background: METRIC_COLOR[m.key] }} />
                {m.label}
              </div>
              <div style={s.value}>
                {v === null ? (
                  <span>{t("metrics.none")}</span>
                ) : (
                  <>
                    <span>{v}</span>
                    <span style={s.unit}>%</span>
                  </>
                )}
              </div>
              <div style={s.foot}>
                <Delta value={delta?.[m.key]} />
                {trend?.[m.key] && <Sparkline values={trend[m.key]!} label={m.label} color={METRIC_COLOR[m.key]} />}
              </div>
            </div>
          );
        })}
        {!hideTraces && (
          <div style={s.card}>
            <div style={s.label}>{t("metrics.traces")}</div>
            <div style={s.value}>
              {current ? (
                <>
                  <span>{current.cases_passed}</span>
                  <span style={s.unit}>{`/${current.cases_total}`}</span>
                </>
              ) : (
                <span>{t("metrics.none")}</span>
              )}
            </div>
            <div style={s.foot} />
          </div>
        )}
      </div>
      {!delta && deltaReason && <div style={s.note}>{t(`delta.reason.${deltaReason}`)}</div>}
    </div>
  );
}
