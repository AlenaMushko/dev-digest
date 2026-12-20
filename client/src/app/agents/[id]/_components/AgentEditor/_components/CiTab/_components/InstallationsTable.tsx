"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { CiInstallation } from "@devdigest/shared";
import { formatWhen } from "@/lib/format";
import { statusKey } from "../helpers";
import { s } from "../styles";

const STATUS_STYLE: Record<string, { color: string; bg: string }> = {
  active: { color: "var(--ok)", bg: "var(--ok-bg)" },
  outdated: { color: "var(--warn)", bg: "var(--warn-bg)" },
  drifted: { color: "var(--warn)", bg: "var(--warn-bg)" },
  error: { color: "var(--crit)", bg: "var(--crit-bg)" },
};

/** One row per non-replaced installation (AC-87). Status is text (manual spelled out), never colour alone. */
export function InstallationsTable({ installations }: { installations: CiInstallation[] }) {
  const t = useTranslations("ci");
  const heads = ["repository", "target", "status", "agentVersion", "format", "lastRun"] as const;
  return (
    <div style={s.wrapTable}>
      <table style={s.table}>
        <thead>
          <tr>
            {heads.map((h) => (
              <th key={h} scope="col" style={s.th}>
                {t(`ciTab.col.${h}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {installations.map((i) => {
            const key = statusKey(i);
            const style = STATUS_STYLE[key];
            return (
              <tr key={i.id}>
                <td style={s.td}>{i.repo}</td>
                <td style={s.td}>{t.has(`ciTab.targetNames.${i.target_type}`) ? t(`ciTab.targetNames.${i.target_type}`) : i.target_type}</td>
                <td style={s.td}>
                  {style ? (
                    <Badge color={style.color} bg={style.bg}>
                      {t(`ciTab.status.${key}`)}
                    </Badge>
                  ) : (
                    t(`ciTab.status.${key}`)
                  )}{" "}
                  {i.status === "pending_pr" && i.pr_url && /^https:\/\//i.test(i.pr_url) && (
                    <a href={i.pr_url} target="_blank" rel="noopener noreferrer" style={s.link}>
                      {t("ciTab.openPr", { number: i.pr_number ?? "" })}
                    </a>
                  )}
                </td>
                <td style={s.td}>{i.agent_version != null ? `v${i.agent_version}` : "—"} </td>
                <td style={s.td}>{i.workflow_format_version ?? "—"} </td>
                <td style={s.td}>
                  {i.last_run_status ? (
                    <>
                      {t(`runs.execution.${i.last_run_status}`)}{" "}
                      {i.last_run_at && <time dateTime={i.last_run_at}>{formatWhen(i.last_run_at)}</time>}
                    </>
                  ) : (
                    <span style={s.muted}>{t("ciTab.noRun")}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
