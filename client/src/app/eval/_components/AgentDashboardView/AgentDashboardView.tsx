"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, ErrorState, Icon } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { EvalMetricCards } from "@/components/eval/EvalMetricCards";
import { RecentRunsTable } from "@/components/eval/RecentRunsTable";
import { Sparkline } from "@/components/eval/Sparkline";
import { isActiveStatus } from "@/components/eval/format";
import { useEvalDashboard, useEvalRun, useStartEvalRun } from "@/lib/hooks/eval";

export interface AgentDashboardViewProps {
  agentId: string;
}

const s = {
  page: { padding: "24px 28px", display: "flex", flexDirection: "column", gap: 20, maxWidth: 1100 } as const,
  head: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" } as const,
  h1: { fontSize: 20, fontWeight: 700, margin: 0 } as const,
  sub: { fontSize: 13, color: "var(--text-muted)", margin: "4px 0 0" } as const,
  h2: { fontSize: 15, fontWeight: 600, margin: 0 } as const,
  back: { fontSize: 13, color: "var(--accent)" } as const,
  alert: { display: "flex", gap: 8, alignItems: "center", padding: "10px 14px", borderRadius: 8, border: "1px solid var(--warn)", background: "var(--bg-elevated)", fontSize: 13 } as const,
  trend: { display: "flex", gap: 24, flexWrap: "wrap", alignItems: "center", fontSize: 13 } as const,
  muted: { color: "var(--text-muted)", fontSize: 13 } as const,
};

/** Single-agent eval dashboard (design 10): metrics, regression alert, trend, runs (AC-32, AC-37, AC-41). */
export function AgentDashboardView({ agentId }: AgentDashboardViewProps): React.ReactElement {
  const t = useTranslations("eval");
  const q = useEvalDashboard(agentId);
  const start = useStartEvalRun(agentId);
  const [startedId, setStartedId] = React.useState<string | null>(null);
  const data = q.data?.kind === "agent" ? q.data : null;

  const activeId = data?.recent_runs.find((r) => isActiveStatus(r.status))?.id ?? startedId;
  const tracked = useEvalRun(activeId);
  const running = start.isPending || (!!tracked.data && isActiveStatus(tracked.data.status));

  const crumb = [{ label: t("page.crumbLab") }, { label: t("page.crumbDashboard") }];
  if (q.isLoading) {
    return (
      <AppShell crumb={crumb}>
        <div style={s.page} aria-busy="true"><span style={s.muted}>{t("dashboard.loading")}</span></div>
      </AppShell>
    );
  }
  if (q.isError || !data) {
    return (
      <AppShell crumb={crumb}>
        <div style={s.page}><ErrorState body={t("dashboard.loadError")} onRetry={() => q.refetch()} /></div>
      </AppShell>
    );
  }

  const trend = (k: "recall" | "precision" | "grounding_pass_rate") => data.trend.map((p) => p[k]);
  return (
    <AppShell crumb={[...crumb, { label: data.agent_name }]}>
      <div style={s.page}>
        <Link href="/eval" style={s.back}>← {t("dashboard.back")}</Link>
        <div style={s.head}>
          <div>
            <h1 style={s.h1}>{data.agent_name}</h1>
            <p style={s.sub}>{t("dashboard.casesSummary", { count: data.cases_total, runs: data.recent_runs.length })}</p>
          </div>
          <Button
            disabled={running || data.cases_total === 0}
            onClick={() => start.mutate(undefined, { onSuccess: (r) => setStartedId(r.run_id) })}
          >
            {running ? t("dashboard.running") : t("dashboard.runEval", { count: data.cases_total })}
          </Button>
        </div>

        {data.alert && (
          <div role="alert" style={s.alert}>
            <Icon.AlertTriangle size={14} />
            <span>{data.alert.text}</span>
          </div>
        )}

        <EvalMetricCards
          current={data.current}
          delta={data.delta}
          deltaReason={data.delta_reason}
          hideTraces
          trend={{ recall: trend("recall"), precision: trend("precision"), grounding_pass_rate: trend("grounding_pass_rate") }}
        />

        <h2 style={s.h2}>{t("dashboard.metricTrend")}</h2>
        {data.trend.length < 2 ? (
          <div style={s.muted}>{t("dashboard.trendEmpty")}</div>
        ) : (
          <div style={s.trend}>
            <span>{t("metrics.recall")} <Sparkline values={trend("recall")} label={t("metrics.recall")} /></span>
            <span>{t("metrics.precision")} <Sparkline values={trend("precision")} label={t("metrics.precision")} /></span>
            <span>{t("metrics.grounding")} <Sparkline values={trend("grounding_pass_rate")} label={t("metrics.grounding")} /></span>
          </div>
        )}

        <h2 style={s.h2}>{t("dashboard.recentRuns")}</h2>
        <RecentRunsTable runs={data.recent_runs} />
      </div>
    </AppShell>
  );
}
