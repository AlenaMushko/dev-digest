/* MultiAgentView — /repos/:repoId/multi-agent. Results of one multi-agent run:
   header, run selector, Columns / Tabs toggle, disagreement block, trace drawer.
   URL state: `pr`, `run`, `view`. */
"use client";

import React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button, EmptyState } from "@devdigest/ui";
import { ApiError } from "@/lib/api";
import { usePulls } from "@/lib/hooks/core";
import { useMultiAgentRun, usePrMultiAgentRuns, useRepoMultiAgentRuns } from "@/lib/hooks/multi-agent";
import { queryKeys } from "@/lib/hooks/keys";
import { NO_VALUE, formatDurationMs, formatUsd } from "@/lib/format";
import { parseView, runMode } from "@/lib/multi-agent";
import RunTraceDrawer from "@/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer";
import { AgentColumns } from "../AgentColumns";
import { AgentTabs } from "../AgentTabs";
import { DisagreementBlock } from "../DisagreementBlock";
import { PrSearch } from "../PrSearch";
import { resolveScreen } from "./helpers";
import { s } from "./styles";

export type MultiAgentViewProps = { repoId: string };

const VIEWS = ["columns", "tabs"] as const;

export function MultiAgentView({ repoId }: MultiAgentViewProps) {
  const t = useTranslations("runs");
  const router = useRouter();
  const params = useSearchParams();
  const prParam = params.get("pr");
  const runParam = params.get("run");
  const view = parseView(params.get("view"));
  const [traceRunId, setTraceRunId] = React.useState<string | null>(null);

  const { data: pulls } = usePulls(repoId);
  const prId = prParam && pulls?.some((p) => p.id === prParam) ? prParam : null;
  const history = usePrMultiAgentRuns(prId);
  const screen = resolveScreen({
    pr: prParam,
    run: runParam,
    pullIds: pulls?.flatMap((p) => (p.id ? [p.id] : [])),
    history: { status: history.status, ids: (history.data ?? []).map((r) => r.id) },
  });
  const runId = screen.kind === "show" ? screen.runId : null;
  const runQuery = useMultiAgentRun(runId);

  // No `pr` in the URL (e.g. the sidebar link): open on the newest run of the repo.
  const qc = useQueryClient();
  const latest = useRepoMultiAgentRuns(screen.kind === "noPr" ? repoId : null);
  const newest = latest.data?.[0];
  React.useEffect(() => {
    if (screen.kind === "noPr" && newest) {
      router.replace(`/repos/${repoId}/multi-agent?pr=${newest.pr_id}&run=${newest.id}`);
    }
  }, [screen.kind, newest, router, repoId]);

  // A run that finished must show its final status in the run selector too.
  const runStatus = runQuery.data?.status;
  React.useEffect(() => {
    if (prId && runStatus && runStatus !== "running") {
      void qc.invalidateQueries({ queryKey: queryKeys.prMultiAgentRuns(prId) });
    }
  }, [qc, prId, runStatus]);

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(key, value);
    router.replace(`/repos/${repoId}/multi-agent?${next.toString()}`);
  };
  const configure = () =>
    router.push(`/repos/${repoId}/multi-agent/new${prId ? `?pr=${prId}` : ""}`);

  const retry = (refetch: () => unknown) => (
    <div role="alert" style={s.alert}>
      <span>{t("errors.loadFailed")}</span>
      <Button kind="secondary" size="sm" onClick={() => void refetch()}>
        {t("errors.retry")}
      </Button>
    </div>
  );
  const search = (
    <PrSearch pulls={pulls ?? []} onSelect={(id) => router.push(`/repos/${repoId}/multi-agent?pr=${id}`)} />
  );
  const message = (text: string) => <div style={s.state}>{text}</div>;

  if (screen.kind === "loading") return <div style={s.root} aria-busy="true">{message(t("page.loading"))}</div>;
  if (screen.kind === "notFound") return <div style={s.root}>{message(t("page.notFound"))}</div>;
  if (screen.kind === "noPr" && (latest.isPending || newest)) {
    return <div style={s.root} aria-busy="true">{message(t("page.loading"))}</div>;
  }
  if (screen.kind === "noPr" || screen.kind === "noRun") {
    return (
      <div style={s.root}>
        {search}
        <EmptyState
          icon="Sparkles"
          title={t("page.noRun.title")}
          body={screen.kind === "noPr" ? t("page.noRun.bodySelect") : t("page.noRun.bodyReady")}
          cta={t("page.configure")}
          onCta={configure}
        />
      </div>
    );
  }
  if (screen.kind === "historyError") return <div style={s.root}>{retry(history.refetch)}</div>;

  // screen.kind === "show"
  if (runQuery.isError && !runQuery.data) {
    const missing = runQuery.error instanceof ApiError && runQuery.error.status === 404;
    return <div style={s.root}>{missing ? message(t("page.notFound")) : retry(runQuery.refetch)}</div>;
  }
  const run = runQuery.data;
  if (!run) return <div style={s.root} aria-busy="true">{message(t("page.loading"))}</div>;
  // An explicit `run` of another PR must never render (the id is untrusted input).
  if (run.pr_id !== prId) return <div style={s.root}>{message(t("page.notFound"))}</div>;

  const pull = pulls?.find((p) => p.id === prId);
  const mode = runMode(run.agent_count, run.concurrency_limit, run.global_concurrency_limit);
  const cost =
    run.cost_status === "complete"
      ? t("page.costTotal", { cost: formatUsd(run.total_cost_usd) })
      : run.cost_status === "partial"
        ? t("page.costPartial", { cost: formatUsd(run.total_cost_usd), known: run.cost_known_count, total: run.agent_count })
        : t("page.costUnknown");
  const elapsed = run.recovered_at
    ? t("page.recovered")
    : run.status === "running"
      ? t("page.running")
      : run.elapsed_ms != null
        ? formatDurationMs(run.elapsed_ms)
        : NO_VALUE;
  const traced = run.columns.find((c) => c.run_id === traceRunId);

  return (
    <div style={s.root}>
      <div style={s.header}>
        {search}
        <div style={s.titleRow}>
          <h1 style={s.h1}>
            <span className="mono" style={s.prNumber}>{`#${pull?.number ?? run.pr_number ?? ""}`}</span>
            {pull?.title}
          </h1>
          <Button kind="secondary" size="sm" icon="Settings" onClick={configure}>
            {t("page.configure")}
          </Button>
        </div>
        <div style={s.meta}>
          <span>{t("page.agentsCount", { count: run.agent_count })}</span>
          {mode.key && <span>{t(`page.${mode.key}`, { limit: mode.limit })}</span>}
          <span>{elapsed}</span>
          <span title={t("page.costScope")}>{cost}</span>
        </div>
        <div style={s.controls}>
          {history.isError ? (
            retry(history.refetch)
          ) : (
            <select
              aria-label={t("page.runSelector")}
              style={s.select}
              value={run.id}
              onChange={(e) => setParam("run", e.target.value)}
            >
              {(history.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {`#${pull?.number ?? run.pr_number ?? ""} · ${new Date(r.ran_at).toLocaleString()} · ${t(`status.${r.status}`)}`}
                </option>
              ))}
            </select>
          )}
          <span style={s.toggle}>
            {VIEWS.map((v) => (
              <Button key={v} kind={view === v ? "primary" : "secondary"} size="sm" aria-pressed={view === v} onClick={() => setParam("view", v)}>
                {t(`page.view.${v}`)}
              </Button>
            ))}
          </span>
        </div>
      </div>

      {view === "tabs" ? (
        <AgentTabs run={run} onViewTrace={setTraceRunId} />
      ) : (
        <AgentColumns run={run} onViewTrace={setTraceRunId} />
      )}
      <DisagreementBlock run={run} />

      {traceRunId && (
        <RunTraceDrawer
          runId={traceRunId}
          prNumber={pull?.number ?? run.pr_number ?? null}
          agentName={traced?.agent_name ?? null}
          findings={traced?.findings ?? []}
          running={traced?.status === "running"}
          onClose={() => setTraceRunId(null)}
        />
      )}
    </div>
  );
}
