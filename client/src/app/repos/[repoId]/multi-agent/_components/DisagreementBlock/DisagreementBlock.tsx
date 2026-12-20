/* DisagreementBlock — "Where agents disagree": the server-computed groups of
   matching findings, conflicts first, then coverage gaps. Read-only. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, SeverityBadge, Toggle } from "@devdigest/ui";
import type { FindingGroup, GroupTake, MultiAgentRun } from "@devdigest/shared";
import { s } from "./styles";

export type DisagreementBlockProps = { run: MultiAgentRun };

const KIND_RANK: Record<FindingGroup["kind"], number> = { conflict: 0, coverage_gap: 1, agreement: 2 };

const STATE_KEY = {
  flagged: "flagged",
  did_not_flag: "didNotFlag",
  pending: "pending",
  failed: "failed",
  cancelled: "cancelled",
} as const satisfies Record<GroupTake["state"], string>;

function TakeRow({ take, run }: { take: GroupTake; run: MultiAgentRun }) {
  const t = useTranslations("runs");
  const [open, setOpen] = React.useState(false);
  const column = run.columns.find((c) => c.run_id === take.run_id);
  // Findings are resolved by their original ids; the group never holds copies.
  const findings = (column?.findings ?? []).filter((f) => take.finding_ids.includes(f.id));
  return (
    <div>
      <div style={s.take}>
        <span style={s.agent}>{take.agent_name ?? t("column.deletedAgent")}</span>
        <span style={s.state}>{t(`conflicts.${STATE_KEY[take.state]}`)}</span>
        {take.state === "flagged" && take.severity && <SeverityBadge severity={take.severity} />}
        {findings.length > 0 && (
          <Button kind="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {t("conflicts.showFindings")}
          </Button>
        )}
      </div>
      {open && (
        <div style={s.expanded}>
          {findings.map((f) => (
            <div key={f.id} style={s.expandedItem}>
              <SeverityBadge severity={f.severity} compact />
              <span>{f.title}</span>
              <span className="mono" style={s.location}>{`${f.file}:${f.start_line}-${f.end_line}`}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DisagreementBlock({ run }: DisagreementBlockProps) {
  const t = useTranslations("runs");
  const [onlyConflicts, setOnlyConflicts] = React.useState(false);
  const doneCount = run.columns.filter((c) => c.status === "done").length;

  const shown = run.groups
    .filter((g) => (onlyConflicts ? g.kind === "conflict" : g.kind !== "agreement"))
    .map((g, i) => ({ g, i }))
    .sort((a, b) => KIND_RANK[a.g.kind] - KIND_RANK[b.g.kind] || a.i - b.i)
    .map(({ g }) => g);

  return (
    <section style={s.root} aria-label={t("conflicts.title")}>
      <div style={s.head}>
        <h2 style={s.title}>{t("conflicts.title")}</h2>
        {doneCount >= 2 && (
          <span style={s.toggle}>
            <Toggle on={onlyConflicts} onChange={setOnlyConflicts} title={t("conflicts.onlyConflicts")} />
            <span aria-hidden="true">{t("conflicts.onlyConflicts")}</span>
          </span>
        )}
      </div>
      {doneCount < 2 ? (
        <div style={s.muted}>{t("conflicts.needTwo")}</div>
      ) : (
        <>
          {shown.length === 0 && (
            <div style={s.muted}>{onlyConflicts ? t("conflicts.emptyConflicts") : t("conflicts.empty")}</div>
          )}
          {shown.map((g) => (
            <div key={g.id} style={s.group}>
              <div style={s.groupHead}>
                <span style={s.groupTitle}>{g.title}</span>
                <span className="mono" style={s.location}>{`${g.file}:${g.start_line}-${g.end_line}`}</span>
                {g.pending && <Badge>{t("conflicts.pending")}</Badge>}
              </div>
              {g.conflict_reasons.length > 0 && (
                <div style={s.reasons}>
                  {g.conflict_reasons.map((r) => (
                    <Badge key={r}>{t(`conflicts.reason.${r}`)}</Badge>
                  ))}
                </div>
              )}
              <div style={s.takes}>
                {g.takes.map((tk) => (
                  <TakeRow key={tk.run_id} take={tk} run={run} />
                ))}
              </div>
            </div>
          ))}
          {run.ungrouped_finding_ids.length > 0 && (
            <div style={s.muted}>{t("conflicts.ungrouped", { count: run.ungrouped_finding_ids.length })}</div>
          )}
        </>
      )}
    </section>
  );
}
