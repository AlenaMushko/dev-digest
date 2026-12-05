import React from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import { s } from "../../styles";
import { toDegradedReason } from "../../helpers";

/** Reasons where a manual re-index can change the outcome (not flag_off / repo_too_large). */
const CAN_REINDEX = new Set(["index_failed", "index_partial", "no_data"]);

/** One info/warning line. `reason` set → the index is incomplete (warning style). */
export function StateNotice({
  reason,
  text,
  onReindex,
  reindexing,
}: {
  reason?: string | null;
  text?: string;
  /** Manual re-index (never automatic). Offered only where re-indexing can help. */
  onReindex?: () => void;
  reindexing?: boolean;
}) {
  const t = useTranslations("blast");
  if (reason !== undefined && reason !== null) {
    const r = toDegradedReason(reason);
    return (
      <div role="status" style={{ ...s.notice, ...s.noticeWarn }} data-testid="blast-degraded" data-reason={r}>
        <Icon.AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
        <span>
          <strong>{t("degraded.title")}. </strong>
          {t(`degraded.${r}`)}
        </span>
        {onReindex && CAN_REINDEX.has(r) && (
          <button type="button" style={s.actionBtn} onClick={onReindex} disabled={reindexing}>
            {reindexing ? t("reindexing") : t("reindex")}
          </button>
        )}
      </div>
    );
  }
  return (
    <div role="status" style={s.notice}>
      <Icon.Info size={15} style={{ flexShrink: 0, marginTop: 1 }} />
      <span>{text}</span>
      {onReindex && (
        <button type="button" style={s.actionBtn} onClick={onReindex} disabled={reindexing}>
          {reindexing ? t("reindexing") : t("reindex")}
        </button>
      )}
    </div>
  );
}
