/* CiRunsTable — the AC-84 columns, shared by the CI Runs page and the agent CI tab
   (the tab hides the agent column). All run text is rendered as text, never as markup. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { CiRun } from "@devdigest/shared";
import { formatUsd, formatWhen } from "@/lib/format";
import { formatDuration, prUrl, safeHref, verdictKey } from "./helpers";
import { s } from "./styles";

const VERDICT_STYLE = {
  pass: { color: "var(--ok)", bg: "var(--ok-bg)" },
  fail: { color: "var(--crit)", bg: "var(--crit-bg)" },
  unknown: { color: "var(--text-secondary)", bg: "var(--bg-hover)" },
} as const;

export function CiRunsTable({ runs, showAgent }: { runs: CiRun[]; showAgent: boolean }) {
  const t = useTranslations("ci");
  const reason = (code: string) => (t.has(`runs.errors.${code}`) ? t(`runs.errors.${code}`) : code);
  const agentLabel = (r: CiRun) =>
    r.attribution === "unattributed" || !r.agent_name
      ? t("runs.unattributed")
      : r.agent_deleted
        ? t("runs.deleted", { name: r.agent_name })
        : r.agent_name;

  return (
    <>
      <p style={s.help}>{t("runs.verdictHelp")}</p>
      <div style={s.wrap}>
        <table style={s.table}>
          <thead>
            <tr>
              {[
                t("runs.table.timestamp"),
                t("runs.table.pullRequest"),
                ...(showAgent ? [t("runs.table.agent")] : []),
                t("runs.table.execution"),
                t("runs.table.verdict"),
                t("runs.table.publish"),
                t("runs.table.findings"),
                t("runs.table.cost"),
                t("runs.table.duration"),
                t("runs.table.run"),
              ].map((h) => (
                <th key={h} scope="col" style={s.th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const v = verdictKey(r);
              const pr = prUrl(r);
              const href = safeHref(r.github_url);
              return (
                <tr key={r.id}>
                  <td style={s.td}>{r.ran_at ? <time dateTime={r.ran_at}>{formatWhen(r.ran_at)}</time> : "—"}</td>
                  <td style={s.td}>
                    {pr && r.pr_number != null ? (
                      <a href={pr} target="_blank" rel="noopener noreferrer" style={s.link}>
                        #{r.pr_number}
                      </a>
                    ) : (
                      "—"
                    )}
                    {r.repo_full_name ? ` · ${r.repo_full_name}` : ""}
                  </td>
                  {showAgent && <td style={s.td}>{agentLabel(r)}</td>}
                  <td style={s.td}>
                    {r.execution_status ? t(`runs.execution.${r.execution_status}`) : "—"}
                    {r.error_code && <span style={s.reason}>{reason(r.error_code)}</span>}
                  </td>
                  <td style={s.td}>
                    <Badge color={VERDICT_STYLE[v].color} bg={VERDICT_STYLE[v].bg}>
                      {t(`runs.verdict.${v}`)}
                    </Badge>
                  </td>
                  <td style={s.td}>
                    {r.publish_status ? t(`runs.publish.${r.publish_status}`) : "—"}
                    {r.publish_status === "failed" && r.publish_error && <span style={s.error}>{r.publish_error}</span>}
                  </td>
                  <td style={s.td}>{r.findings_count ?? "—"}</td>
                  <td style={s.td}>{formatUsd(r.cost_usd)}</td>
                  <td style={s.td}>{formatDuration(r.duration_s)}</td>
                  <td style={s.td}>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" style={s.link}>
                        {t("runs.view")}
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
