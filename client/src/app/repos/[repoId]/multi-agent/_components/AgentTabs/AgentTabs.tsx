/* AgentTabs — one tab per agent run; the active tab shows a summary card and
   the agent's findings, each expandable with Accept / Dismiss. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, CategoryTag, CircularScore, Icon, SeverityBadge } from "@devdigest/ui";
import type { AgentColumn, FindingRecord, MultiAgentRun } from "@devdigest/shared";
import { useMultiAgentFindingAction } from "@/lib/hooks/multi-agent";
import { NO_VALUE, formatDurationMs, formatUsd } from "@/lib/format";
import { s } from "./styles";

export type AgentTabsProps = {
  run: MultiAgentRun;
  onViewTrace: (runId: string) => void;
};

/** A "coming soon" action: focusable, aria-disabled, explained by its tooltip. */
function SoonButton({ label, hint }: { label: string; hint: string }) {
  const id = React.useId();
  return (
    <>
      <button type="button" aria-disabled="true" aria-describedby={id} style={s.soon} onClick={(e) => e.preventDefault()}>
        {label}
      </button>
      <span id={id} role="tooltip" style={s.srOnly}>
        {hint}
      </span>
    </>
  );
}

function FindingItem({ finding, runId }: { finding: FindingRecord; runId: string }) {
  const t = useTranslations("runs");
  const [open, setOpen] = React.useState(false);
  const action = useMultiAgentFindingAction(runId);
  const bodyId = React.useId();
  return (
    <div style={s.finding}>
      <button type="button" style={s.findingHead} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        <SeverityBadge severity={finding.severity} />
        <span>{finding.title}</span>
        {finding.accepted_at != null && <Badge>{t("finding.accepted")}</Badge>}
        {finding.dismissed_at != null && <Badge>{t("finding.dismissed")}</Badge>}
      </button>
      {open && (
        <div id={bodyId} style={s.findingBody}>
          <div style={s.facts}>
            <CategoryTag category={finding.category} />
            <span className="mono">{`${finding.file}:${finding.start_line}-${finding.end_line}`}</span>
            <span>{`${Math.round(finding.confidence * 100)}%`}</span>
          </div>
          <p style={s.text}>{finding.rationale}</p>
          {finding.suggestion != null && (
            <>
              <span style={s.label}>{t("trace.suggestedFix")}</span>
              <p style={s.text}>{finding.suggestion}</p>
            </>
          )}
          <div style={s.actions}>
            <Button
              kind="primary"
              size="sm"
              aria-pressed={finding.accepted_at != null}
              onClick={() => action.mutate({ findingId: finding.id, action: "accept" })}
            >
              {t("actions.accept")}
            </Button>
            <Button
              kind="secondary"
              size="sm"
              aria-pressed={finding.dismissed_at != null}
              onClick={() => action.mutate({ findingId: finding.id, action: "dismiss" })}
            >
              {t("actions.dismiss")}
            </Button>
            <SoonButton label={t("actions.learn")} hint={t("actions.learnSoon")} />
            <SoonButton label={t("actions.eval")} hint={t("actions.evalSoon")} />
          </div>
        </div>
      )}
    </div>
  );
}

function Detail({ col, runId, onViewTrace }: { col: AgentColumn; runId: string; onViewTrace: (id: string) => void }) {
  const t = useTranslations("runs");
  const stopped = col.status === "failed" || col.status === "cancelled";
  return (
    <>
      <div style={s.summary}>
        {col.status === "done" && col.score != null ? <CircularScore score={col.score} size={48} /> : <span>{NO_VALUE}</span>}
        <div style={s.summaryText}>
          <p style={s.text}>{col.summary ?? t("tabs.noSummary")}</p>
          <div style={s.summaryMeta}>
            <span>{col.duration_ms != null ? formatDurationMs(col.duration_ms) : NO_VALUE}</span>
            <span>{formatUsd(col.cost_usd)}</span>
          </div>
        </div>
        {col.status !== "queued" && col.status !== "running" && (
          <Button kind="ghost" size="sm" onClick={() => onViewTrace(col.run_id)}>
            {t("viewTrace")}
          </Button>
        )}
      </div>
      {stopped && <div style={s.error}>{col.error ?? t("column.failedNoReason")}</div>}
      {col.status === "done" && col.findings.length === 0 && <div style={s.muted}>{t("column.noFindings")}</div>}
      <div style={s.findings}>
        {col.findings.map((f) => (
          <FindingItem key={f.id} finding={f} runId={runId} />
        ))}
      </div>
    </>
  );
}

export function AgentTabs({ run, onViewTrace }: AgentTabsProps) {
  const t = useTranslations("runs");
  const [activeId, setActiveId] = React.useState(run.columns[0]?.run_id ?? "");
  const refs = React.useRef(new Map<string, HTMLButtonElement>());
  const cols = run.columns;
  const active = cols.find((c) => c.run_id === activeId) ?? cols[0];

  const move = (to: number) => {
    const next = cols[(to + cols.length) % cols.length];
    if (!next) return;
    setActiveId(next.run_id);
    refs.current.get(next.run_id)?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === "ArrowRight") move(i + 1);
    else if (e.key === "ArrowLeft") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(cols.length - 1);
    else return;
    e.preventDefault();
  };

  if (!active) return null;
  return (
    <div style={s.root}>
      <div role="tablist" aria-label={t("page.agentsCount", { count: cols.length })} style={s.tablist}>
        {cols.map((c, i) => {
          const on = c.run_id === active.run_id;
          return (
            <button
              key={c.run_id}
              ref={(el) => {
                if (el) refs.current.set(c.run_id, el);
                else refs.current.delete(c.run_id);
              }}
              type="button"
              role="tab"
              id={`tab-${c.run_id}`}
              aria-selected={on}
              aria-controls={`panel-${c.run_id}`}
              tabIndex={on ? 0 : -1}
              style={s.tab(on)}
              onClick={() => setActiveId(c.run_id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <Icon.Cpu size={14} />
              <span>{c.agent_name ?? t("column.deletedAgent")}</span>
              <span className="tnum" style={s.tabScore}>
                {c.status === "done" && c.score != null ? c.score : NO_VALUE}
              </span>
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`panel-${active.run_id}`} aria-labelledby={`tab-${active.run_id}`}>
        <Detail col={active} runId={run.id} onViewTrace={onViewTrace} />
      </div>
    </div>
  );
}
