"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, Icon } from "@devdigest/ui";
import type { EvalRunSummary } from "@devdigest/shared";
import { CompareRunsModal } from "../CompareRunsModal";
import { pct, ranAt, usd } from "../format";

export interface RecentRunsTableProps {
  runs: EvalRunSummary[];
}

const th = { textAlign: "left", fontSize: 11, fontWeight: 600, color: "var(--text-muted)", padding: "8px 10px", textTransform: "uppercase", letterSpacing: "0.04em" } as const;
const td = { padding: "9px 10px", fontSize: 13, borderTop: "1px solid var(--border)", whiteSpace: "nowrap" } as const;

const metric = (v: number | null) => {
  const p = pct(v);
  return p === null ? "—" : p;
};

/** Recent runs with select-two → Compare (AC-34, AC-35). */
export function RecentRunsTable({ runs }: RecentRunsTableProps): React.ReactElement {
  const t = useTranslations("eval");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [comparing, setComparing] = React.useState<[string, string] | null>(null);

  const toggle = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < 2 ? [...cur, id] : cur));

  // Older run first, so deltas read "old → new".
  const openCompare = () => {
    const picked = runs.filter((r) => selected.includes(r.id)).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
    if (picked.length === 2) setComparing([picked[0]!.id, picked[1]!.id]);
  };

  if (runs.length === 0) return <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 12 }}>{t("runsTable.empty")}</div>;

  const c = (k: string) => t(`runsTable.cols.${k}`);
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8, justifyContent: "flex-end" }}>
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("runsTable.selected", { count: selected.length })}</span>
        <Button kind="primary" size="sm" icon="GitBranch" disabled={selected.length !== 2} onClick={openCompare}>
          {t("runsTable.compare")}
        </Button>
      </div>
      <div style={{ overflowX: "auto", border: "1px solid var(--border)", borderRadius: 8 }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={th} />
              {["ranAt", "version", "config", "dataset", "model", "recall", "precision", "grounding", "pass", "cost"].map((k) => (
                <th key={k} style={th} scope="col">
                  {c(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td style={td}>
                  <input
                    type="checkbox"
                    aria-label={t("runsTable.selectRun", { version: `v${r.agent_version}` })}
                    checked={selected.includes(r.id)}
                    disabled={!selected.includes(r.id) && selected.length >= 2}
                    onChange={() => toggle(r.id)}
                  />
                </td>
                <td style={td}>{ranAt(r.created_at)}</td>
                <td style={td}>
                  <span>{`v${r.agent_version}`}</span>
                  {r.errored_cases > 0 && (
                    <span role="img" aria-label={t("runsTable.warning")} title={t("runsTable.warning")} style={{ marginLeft: 6, color: "var(--warn)" }}>
                      <Icon.AlertTriangle size={13} />
                    </span>
                  )}
                </td>
                <td className="mono" style={td}>{r.config_version}</td>
                <td className="mono" style={td}>{r.dataset_version}</td>
                <td style={td}>{r.model}</td>
                <td style={td}>{metric(r.recall)}</td>
                <td style={td}>{metric(r.precision)}</td>
                <td style={td}>{metric(r.grounding_pass_rate)}</td>
                <td style={td}>{`${r.cases_passed}/${r.cases_total}`}</td>
                <td style={td}>{usd(r.cost_usd) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {comparing && <CompareRunsModal runIdA={comparing[0]} runIdB={comparing[1]} onClose={() => setComparing(null)} />}
    </div>
  );
}
