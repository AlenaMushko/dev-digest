/* CiSyncBanner — AC-82: a failed (or rate-limited) sync shows the error code, when it failed and the
   last successful sync. Renders nothing while the sync is healthy. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CiSyncStatus } from "@devdigest/shared";
import { formatWhen } from "@/lib/format";

const box: React.CSSProperties = {
  border: "1px solid var(--crit)",
  background: "var(--crit-bg)",
  color: "var(--text-primary)",
  borderRadius: 8,
  padding: "10px 14px",
  marginBottom: 14,
  fontSize: 13,
  display: "flex",
  flexWrap: "wrap",
  gap: "4px 16px",
};

function Time({ iso }: { iso: string | null }) {
  const t = useTranslations("ci");
  return iso ? <time dateTime={iso}>{formatWhen(iso)}</time> : <span>{t("runs.sync.never")}</span>;
}

export function CiSyncBanner({ sync }: { sync: CiSyncStatus | undefined }) {
  const t = useTranslations("ci");
  if (!sync || (sync.status !== "error" && sync.status !== "rate_limited")) return null;
  return (
    <div role="alert" style={box}>
      <strong>{sync.status === "rate_limited" ? t("runs.sync.rateLimited") : t("runs.sync.errorTitle")}</strong>
      {sync.error_code && (
        <span>
          {t("runs.sync.code")}: <code>{sync.error_code}</code>
        </span>
      )}
      {sync.status === "rate_limited" ? (
        <span>
          {t("runs.sync.resetsAt")}: <Time iso={sync.reset_at} />
        </span>
      ) : (
        <span>
          {t("runs.sync.failedAt")}: <Time iso={sync.last_error_at} />
        </span>
      )}
      <span>
        {t("runs.sync.lastSuccess")}: <Time iso={sync.last_success_at} />
      </span>
    </div>
  );
}
