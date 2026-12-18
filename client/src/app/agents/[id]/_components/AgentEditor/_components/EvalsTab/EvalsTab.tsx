"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge, Button, EmptyState, ErrorState, Icon } from "@devdigest/ui";
import type { EvalCaseListItem } from "@devdigest/shared";
import { EvalCaseModal } from "@/components/eval/EvalCaseModal";
import { EvalMetricCards } from "@/components/eval/EvalMetricCards";
import { RecentRunsTable } from "@/components/eval/RecentRunsTable";
import { isActiveStatus } from "@/components/eval/format";
import {
  useDeleteEvalCase,
  useEvalCases,
  useEvalDashboard,
  useEvalRun,
  useEvalRuns,
  useStartEvalRun,
} from "@/lib/hooks/eval";

export interface EvalsTabProps {
  agentId: string;
}

const s = {
  wrap: { padding: "20px 24px", display: "flex", flexDirection: "column", gap: 20, maxWidth: 1000 } as const,
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" } as const,
  h2: { fontSize: 15, fontWeight: 600, margin: 0 } as const,
  actions: { display: "flex", alignItems: "center", gap: 8 } as const,
  list: { display: "flex", flexDirection: "column", border: "1px solid var(--border)", borderRadius: 9, overflow: "hidden" } as const,
  row: { display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", borderTop: "1px solid var(--border)" } as const,
  name: { fontWeight: 600, fontSize: 13, minWidth: 0, flex: "0 1 260px", overflow: "hidden", textOverflow: "ellipsis" } as const,
  meta: { fontSize: 12, color: "var(--text-muted)", flex: 1 } as const,
  alert: { color: "var(--crit)", fontSize: 13 } as const,
  muted: { fontSize: 13, color: "var(--text-muted)" } as const,
  link: { fontSize: 13, color: "var(--accent)" } as const,
  scoring: { fontSize: 12, color: "var(--text-muted)", border: "1px solid var(--border)", borderRadius: 9, padding: "8px 14px" } as const,
  scoringList: { margin: "8px 0 4px", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 } as const,
};

const SCORING_KEYS = ["labelling", "dismissed", "location", "wide", "small", "context", "grounding"] as const;

/** Agent Editor → Evals tab: metrics, case list, run controls, run history (AC-30, AC-36, AC-38, AC-41, AC-42). */
export function EvalsTab({ agentId }: EvalsTabProps): React.ReactElement {
  const t = useTranslations("eval");
  const cases = useEvalCases(agentId);
  const dashboard = useEvalDashboard(agentId);
  const runs = useEvalRuns(agentId);
  const start = useStartEvalRun(agentId);
  const del = useDeleteEvalCase();
  const [modal, setModal] = React.useState<{ evalCase: EvalCaseListItem | null } | null>(null);
  const [startedRunId, setStartedRunId] = React.useState<string | null>(null);

  const activeFromList = runs.data?.find((r) => isActiveStatus(r.status));
  const trackedId = activeFromList?.id ?? startedRunId;
  const tracked = useEvalRun(trackedId);
  const activeRun = tracked.data && isActiveStatus(tracked.data.status) ? tracked.data : activeFromList ?? null;
  const busy = !!activeRun || start.isPending;

  const startRun = (caseId?: string) =>
    start.mutate(caseId ? { case_id: caseId } : undefined, { onSuccess: (r) => setStartedRunId(r.run_id) });

  const onDelete = (c: EvalCaseListItem) => {
    if (window.confirm(t("evalsTab.confirmDelete", { name: c.name }))) del.mutate({ agentId, caseId: c.id });
  };

  const items = cases.data ?? [];
  const passed = items.filter((c) => c.last_result?.status === "pass").length;
  const current = dashboard.data?.kind === "agent" ? dashboard.data : null;

  let list: React.ReactNode;
  if (cases.isLoading) list = <div style={s.muted} aria-busy="true">{t("evalsTab.loadingCases")}</div>;
  else if (cases.isError) list = <ErrorState body={t("evalsTab.loadError")} onRetry={() => cases.refetch()} />;
  else if (items.length === 0) list = <EmptyState icon="FileText" title={t("evalsTab.emptyCases")} />;
  else
    list = (
      <div style={s.list}>
        {items.map((c, i) => {
          const first = c.expected_output[0];
          const lr = c.last_result;
          return (
            <div key={c.id} style={{ ...s.row, borderTop: i === 0 ? "none" : s.row.borderTop }}>
              <span style={s.name} title={c.name}>{c.name}</span>
              {first ? (
                <Badge>{`${first.severity ?? "—"} · ${first.category ?? "—"}`}</Badge>
              ) : (
                <Badge>{t("evalsTab.emptyChip")}</Badge>
              )}
              <span style={s.meta}>
                {lr ? t("evalsTab.expected", { expected: lr.expected, got: lr.got }) : t("evalsTab.neverRun")}
              </span>
              <Button kind="ghost" size="sm" disabled={busy} aria-label={t("evalsTab.runCase", { name: c.name })} onClick={() => startRun(c.id)}>
                <Icon.Play size={12} />
              </Button>
              <Button kind="ghost" size="sm" aria-label={t("evalsTab.editCase", { name: c.name })} onClick={() => setModal({ evalCase: c })}>
                <Icon.Edit size={12} />
              </Button>
              <Button kind="ghost" size="sm" aria-label={t("evalsTab.deleteCase", { name: c.name })} onClick={() => onDelete(c)}>
                <Icon.Trash size={12} />
              </Button>
            </div>
          );
        })}
      </div>
    );

  return (
    <section style={s.wrap}>
      <div style={s.head}>
        <h2 style={s.h2}>{t("evalsTab.metricsTitle")}</h2>
        <Link href={`/eval/${agentId}`} style={s.link}>{t("evalsTab.viewDashboard")}</Link>
      </div>
      {dashboard.isError && <ErrorState body={t("evalsTab.metricsError")} onRetry={() => dashboard.refetch()} />}
      <EvalMetricCards current={current?.current ?? null} delta={current?.delta ?? null} deltaReason={current?.delta_reason ?? null} />

      <div style={s.head}>
        <div style={s.actions}>
          <h2 style={s.h2}>{t("evalsTab.casesHeading")}</h2>
          {items.length > 0 && <Badge>{t("evalsTab.passing", { passed, total: items.length })}</Badge>}
        </div>
        <div style={s.actions}>
          {activeRun && <span style={s.muted}>{t("evalsTab.progress", { done: activeRun.cases_done, total: activeRun.cases_total })}</span>}
          <Button kind="secondary" onClick={() => setModal({ evalCase: null })}>{t("evalsTab.newCase")}</Button>
          <Button disabled={busy || items.length === 0} onClick={() => startRun()}>
            {t("evalsTab.runAll", { count: items.length })}
          </Button>
        </div>
      </div>
      {start.isError && (
        <div role="alert" style={s.alert}>{t("evalsTab.startError", { message: start.error?.message ?? "" })}</div>
      )}
      {del.isError && (
        <div role="alert" style={s.alert}>{t("evalsTab.deleteError", { message: del.error?.message ?? "" })}</div>
      )}
      {list}

      <div style={s.head}>
        <h2 style={s.h2}>{t("evalsTab.recentRuns")}</h2>
      </div>
      {runs.isError ? (
        <ErrorState body={t("evalsTab.runsError")} onRetry={() => runs.refetch()} />
      ) : (
        <RecentRunsTable runs={runs.data ?? []} />
      )}

      <details style={s.scoring}>
        <summary style={{ cursor: "pointer" }}>{t("evalsTab.scoring.title")}</summary>
        <ul style={s.scoringList}>
          {SCORING_KEYS.map((k) => (
            <li key={k}>{t(`evalsTab.scoring.${k}`)}</li>
          ))}
        </ul>
      </details>

      {modal && (
        <EvalCaseModal agentId={agentId} evalCase={modal.evalCase} onClose={() => setModal(null)} />
      )}
    </section>
  );
}
