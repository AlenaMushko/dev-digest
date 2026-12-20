/* AgentColumns — one column per agent run: header (label, status, duration,
   cost, score), findings, footer; a live line while the run is queued/running. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, CircularScore, Icon, SeverityBadge } from "@devdigest/ui";
import type { AgentColumn, MultiAgentRun } from "@devdigest/shared";
import { useRunEvents } from "@/lib/hooks/reviews";
import { NO_VALUE, formatDurationMs, formatUsd } from "@/lib/format";
import { s } from "./styles";

export type AgentColumnsProps = {
  run: MultiAgentRun;
  onViewTrace: (runId: string) => void;
};

/** Message of the newest event of one run's stream (highest `seq`). */
function LiveLine({ runId }: { runId: string }) {
  const t = useTranslations("runs");
  const { events } = useRunEvents([runId]);
  const latest = events.reduce<(typeof events)[number] | null>((a, e) => (a == null || e.seq > a.seq ? e : a), null);
  return (
    <div style={s.live} aria-live="polite">
      {latest?.msg ?? t("column.liveIdle")}
    </div>
  );
}

function Column({ col, onViewTrace }: { col: AgentColumn; onViewTrace: (runId: string) => void }) {
  const t = useTranslations("runs");
  const live = col.status === "queued" || col.status === "running";
  const stopped = col.status === "failed" || col.status === "cancelled";
  const hasTrace = col.status === "done" || stopped;
  return (
    <section style={s.column} aria-label={col.agent_name ?? t("column.deletedAgent")}>
      <header style={s.header}>
        <Icon.Cpu size={16} />
        <div style={s.headerText}>
          <span style={s.name}>{col.agent_name ?? t("column.deletedAgent")}</span>
          <span style={s.meta}>
            <Badge>{t(`status.${col.status}`)}</Badge>
            <span>{col.duration_ms != null ? formatDurationMs(col.duration_ms) : NO_VALUE}</span>
            <span>{formatUsd(col.cost_usd)}</span>
          </span>
        </div>
        {col.status === "done" && col.score != null ? <CircularScore score={col.score} size={36} /> : <span>{NO_VALUE}</span>}
      </header>
      <div style={s.body}>
        {live && <LiveLine runId={col.run_id} />}
        {stopped && <div style={s.error}>{col.error ?? t("column.failedNoReason")}</div>}
        {col.status === "done" && col.findings.length === 0 && <div style={s.muted}>{t("column.noFindings")}</div>}
        {col.status === "done" &&
          col.findings.map((f) => (
            <div key={f.id} style={s.finding}>
              <SeverityBadge severity={f.severity} />
              <span style={s.findingTitle} title={f.title}>
                {f.title}
              </span>
              <span className="mono" style={s.location}>{`${f.file}:${f.start_line}`}</span>
              {f.accepted_at != null && <Badge>{t("finding.accepted")}</Badge>}
              {f.dismissed_at != null && <Badge>{t("finding.dismissed")}</Badge>}
            </div>
          ))}
      </div>
      <footer style={s.footer}>
        {hasTrace ? (
          <Button kind="ghost" size="sm" onClick={() => onViewTrace(col.run_id)}>
            {t("viewTrace")}
          </Button>
        ) : (
          <span />
        )}
        {col.status === "done" && <span>{t("column.findingsCount", { count: col.findings.length })}</span>}
      </footer>
    </section>
  );
}

export function AgentColumns({ run, onViewTrace }: AgentColumnsProps) {
  return (
    <div style={s.scroller}>
      {run.columns.map((c) => (
        <Column key={c.run_id} col={c} onViewTrace={onViewTrace} />
      ))}
    </div>
  );
}
