"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CiUpdateResult } from "@devdigest/shared";
import { s } from "../styles";

/** Per-repository outcome of "Update CI config" (AC-49): "n of m updated", never a global success on a partial failure. */
export function UpdateResults({ result }: { result: CiUpdateResult }) {
  const t = useTranslations("ci");
  const allOk = result.total > 0 && result.updated === result.total;
  return (
    <div>
      <p style={s.summary} role="status">
        {allOk ? t("ciTab.updateSuccess") : t("ciTab.updateSummary", { updated: result.updated, total: result.total })}
      </p>
      <ul style={s.results}>
        {result.results.map((r) => (
          <li key={r.installation_id} style={r.ok ? s.ok : s.fail}>
            <strong>{r.repo}</strong>{" "}
            {r.ok ? (
              r.pr_url && /^https:\/\//i.test(r.pr_url) ? (
                <a href={r.pr_url} target="_blank" rel="noopener noreferrer" style={s.link}>
                  {t("ciTab.openPr", { number: "" })}
                </a>
              ) : null
            ) : (
              <span>{[r.error_code, r.message].filter(Boolean).join(": ")}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
