"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge, EmptyState, ErrorState } from "@devdigest/ui";
import type { EvalDashboardRow } from "@devdigest/shared";
import { AppShell } from "@/components/app-shell";
import { RecentRunsTable } from "@/components/eval/RecentRunsTable";
import { Sparkline } from "@/components/eval/Sparkline";
import { pct, points } from "@/components/eval/format";
import { METRIC_COLOR } from "@/components/eval/metricColors";
import { useEvalDashboard } from "@/lib/hooks/eval";

const s = {
  page: { padding: "24px 28px", display: "flex", flexDirection: "column", gap: 20, maxWidth: 1100 } as const,
  h1: { fontSize: 20, fontWeight: 700, margin: 0 } as const,
  sub: { fontSize: 13, color: "var(--text-muted)", margin: "4px 0 0" } as const,
  h2: { fontSize: 15, fontWeight: 600, margin: 0 } as const,
  table: { width: "100%", borderCollapse: "collapse" } as const,
  th: { textAlign: "left", fontSize: 11, fontWeight: 600, color: "var(--text-muted)", padding: "8px 10px", textTransform: "uppercase", letterSpacing: "0.04em" } as const,
  td: { padding: "10px", fontSize: 13, borderTop: "1px solid var(--border)", whiteSpace: "nowrap" } as const,
  box: { border: "1px solid var(--border)", borderRadius: 8, overflowX: "auto" } as const,
  link: { color: "var(--accent)", fontWeight: 600 } as const,
  muted: { color: "var(--text-muted)", fontSize: 13 } as const,
};

function Metric({ value, delta }: { value: number | null | undefined; delta: number | null | undefined }) {
  const t = useTranslations("eval");
  const p = points(delta);
  return (
    <span>
      {pct(value) ?? t("metrics.none")}
      {p !== null && p !== 0 && (
        <span style={{ marginLeft: 6, fontSize: 11, color: "var(--text-muted)" }}>{p > 0 ? `▲${p}` : `▼${Math.abs(p)}`}</span>
      )}
    </span>
  );
}

function AgentRow({ row }: { row: EvalDashboardRow }) {
  const t = useTranslations("eval");
  const r = row.last_run;
  const d = row.delta;
  return (
    <tr>
      <td style={s.td}>
        <Link href={`/eval/${row.agent_id}`} style={s.link}>{row.agent_name}</Link>
      </td>
      <td style={s.td}>{row.model ?? t("metrics.none")}</td>
      <td style={s.td}>{r ? `v${r.agent_version}` : <span style={s.muted}>{t("dashboard.neverRun")}</span>}</td>
      <td style={s.td}>{r ? `${r.cases_passed} / ${r.cases_total}` : t("metrics.none")}</td>
      <td style={s.td}><Metric value={r?.recall} delta={d?.recall} /></td>
      <td style={s.td}><Metric value={r?.precision} delta={d?.precision} /></td>
      <td style={s.td}><Metric value={r?.grounding_pass_rate} delta={d?.grounding_pass_rate} /></td>
      <td style={s.td}><Sparkline values={row.trend.map((p) => p.recall)} label={t("metrics.recall")} color={METRIC_COLOR.recall} /></td>
    </tr>
  );
}

/** All-agents eval dashboard (design 11, without "Run all agents"; AC-37, AC-41). */
export function EvalDashboardView(): React.ReactElement {
  const t = useTranslations("eval");
  const q = useEvalDashboard();
  const data = q.data?.kind === "all" ? q.data : null;
  const cols = ["agent", "model", "version", "pass", "recall", "precision", "grounding", "trend"] as const;

  let body: React.ReactNode;
  if (q.isLoading) body = <div style={s.muted} aria-busy="true">{t("dashboard.loading")}</div>;
  else if (q.isError || !data) body = <ErrorState body={t("dashboard.loadError")} onRetry={() => q.refetch()} />;
  else if (data.agents.length === 0) body = <EmptyState icon="Cpu" title={t("dashboard.noAgents")} />;
  else
    body = (
      <>
        <div style={s.box}>
          <table style={s.table}>
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c} style={s.th} scope="col">{t(`dashboard.cols.${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.agents.map((row) => (
                <AgentRow key={row.agent_id} row={row} />
              ))}
            </tbody>
          </table>
        </div>
        <h2 style={s.h2}>{t("dashboard.recentRunsAll")}</h2>
        {data.recent_runs.length === 0 ? (
          <div style={s.muted}>{t("dashboard.noRuns")}</div>
        ) : (
          <RecentRunsTable runs={data.recent_runs} />
        )}
      </>
    );

  return (
    <AppShell crumb={[{ label: t("page.crumbLab") }, { label: t("page.crumbDashboard") }]}>
      <div style={s.page}>
        <div>
          <h1 style={s.h1}>{t("dashboard.title")}</h1>
          <p style={s.sub}>{t("dashboard.subtitle")}</p>
        </div>
        {data && data.agents.length > 0 && <Badge>{t("dashboard.agents")}: {data.agents.length}</Badge>}
        {body}
      </div>
    </AppShell>
  );
}
