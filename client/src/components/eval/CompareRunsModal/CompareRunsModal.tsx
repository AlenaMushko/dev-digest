"use client";

import { useTranslations } from "next-intl";
import { Button, Icon, Modal } from "@devdigest/ui";
import type { EvalCompare } from "@devdigest/shared";
import { useEvalCompare } from "@/lib/hooks/eval";
import { pct, points, usd } from "../format";
import { lineDiff } from "./helpers";

export interface CompareRunsModalProps {
  runIdA: string;
  runIdB: string;
  onClose: () => void;
}

const s = {
  body: { padding: 24, display: "flex", flexDirection: "column", gap: 20 } as const,
  cards: { display: "flex", gap: 12, flexWrap: "wrap" } as const,
  card: { flex: "1 1 140px", background: "var(--bg-surface)", border: "1px solid var(--border)", borderRadius: 9, padding: "12px 14px" } as const,
  label: { fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" } as const,
  values: { display: "flex", alignItems: "baseline", gap: 8, marginTop: 6, fontSize: 20, fontWeight: 700 } as const,
  was: { fontSize: 13, fontWeight: 500, color: "var(--text-muted)" } as const,
  meta: { display: "grid", gridTemplateColumns: "140px 1fr 1fr", gap: "6px 12px", fontSize: 13 } as const,
  muted: { color: "var(--text-muted)" } as const,
  warnings: { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 } as const,
  warn: { display: "flex", gap: 8, alignItems: "center", padding: "8px 12px", borderRadius: 7, border: "1px solid var(--warn)", fontSize: 13 } as const,
  diff: { background: "var(--bg-surface)", border: "1px solid var(--border)", borderRadius: 8, padding: 12, fontSize: 12.5, lineHeight: 1.6 } as const,
  heading: { fontSize: 12, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 8 } as const,
};

function Side({ v }: { v: string | null }) {
  return <span>{v === null ? "—" : v}</span>;
}

function DeltaText({ d }: { d: number | null }) {
  const p = points(d);
  if (p === null || p === 0) return null;
  const up = p > 0;
  const I = up ? Icon.ArrowUp : Icon.ArrowDown;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 12, color: up ? "var(--ok)" : "var(--crit)" }}>
      <I size={12} />
      {Math.abs(p)}pt
    </span>
  );
}

function Content({ c }: { c: EvalCompare }) {
  const t = useTranslations("eval");
  const cards = [
    { label: t("metrics.recall"), a: pct(c.a.recall), b: pct(c.b.recall), d: c.deltas.recall, unit: "%" },
    { label: t("metrics.precision"), a: pct(c.a.precision), b: pct(c.b.precision), d: c.deltas.precision, unit: "%" },
    { label: t("metrics.grounding"), a: pct(c.a.grounding_pass_rate), b: pct(c.b.grounding_pass_rate), d: c.deltas.grounding_pass_rate, unit: "%" },
    { label: t("metrics.cost"), a: usd(c.a.cost_usd), b: usd(c.b.cost_usd), d: null, unit: "" },
  ];
  const rows = [
    { label: t("compare.versions"), a: `v${c.a.agent_version}`, b: `v${c.b.agent_version}` },
    { label: t("compare.model"), a: c.a.model, b: c.b.model },
    { label: t("compare.configVersion"), a: c.a.config_version, b: c.b.config_version },
    { label: t("compare.datasetVersion"), a: c.a.dataset_version, b: c.b.dataset_version },
  ];
  return (
    <div style={s.body}>
      {c.warnings.length > 0 && (
        <ul aria-label={t("compare.warningsLabel")} style={s.warnings}>
          {c.warnings.map((w) => (
            <li key={w} style={s.warn}>
              <Icon.AlertTriangle size={14} />
              <span>{t(`compare.warnings.${w}`)}</span>
            </li>
          ))}
        </ul>
      )}
      <div style={s.cards}>
        {cards.map((m) => (
          <div key={m.label} style={s.card}>
            <div style={s.label}>{m.label}</div>
            <div style={s.values}>
              <span style={s.was}>
                <Side v={m.a === null ? null : m.a + m.unit} />
              </span>
              <span aria-hidden>→</span>
              <Side v={m.b === null ? null : m.b + m.unit} />
              <DeltaText d={m.d} />
            </div>
          </div>
        ))}
      </div>
      <div style={s.meta}>
        {rows.map((r) => (
          <div key={r.label} style={{ display: "contents" }}>
            <span style={s.muted}>{r.label}</span>
            <span>{r.a}</span>
            <span>{r.b}</span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
        {c.config_changed ? t("compare.configChanged") : t("compare.configSame")}
      </div>
      <div>
        <div style={s.heading}>{t("compare.promptDiff")}</div>
        <div className="mono" style={s.diff}>
          {lineDiff(c.a_config.system_prompt, c.b_config.system_prompt).map((l, i) => (
            <div
              key={i}
              style={{
                whiteSpace: "pre-wrap",
                background: l.kind === "add" ? "var(--ok-bg, rgba(46,160,67,.15))" : l.kind === "del" ? "var(--crit-bg, rgba(248,81,73,.15))" : undefined,
              }}
            >
              <span aria-label={l.kind === "add" ? t("compare.new") : l.kind === "del" ? t("compare.old") : undefined} style={s.muted}>
                {l.kind === "add" ? "+ " : l.kind === "del" ? "− " : "  "}
              </span>
              <span>{l.text}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Design 9 without Promote (user decision): metric deltas, versions, line diff of the prompts, warnings. */
export function CompareRunsModal({ runIdA, runIdB, onClose }: CompareRunsModalProps): React.ReactElement {
  const t = useTranslations("eval");
  const q = useEvalCompare(runIdA, runIdB);
  const c = q.data;
  return (
    <Modal
      width={760}
      title={c ? t("compare.title", { a: `v${c.a.agent_version}`, b: `v${c.b.agent_version}` }) : t("compare.title", { a: "…", b: "…" })}
      subtitle={t("compare.subtitle")}
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <Button kind="secondary" onClick={onClose}>
            {t("compare.close")}
          </Button>
        </div>
      }
    >
      {q.isLoading ? (
        <div style={s.body}>{t("compare.loading")}</div>
      ) : q.isError || !c ? (
        <div role="alert" style={s.body}>
          {t("compare.error")}
        </div>
      ) : (
        <Content c={c} />
      )}
    </Modal>
  );
}
