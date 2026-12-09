"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CoverageReasonKey } from "../../helpers";

const box: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "4px 12px",
  fontSize: 12.5,
  color: "var(--text-muted)",
};
const list: React.CSSProperties = { display: "contents", listStyle: "none", margin: 0, padding: 0 };

/** Why the tour may be incomplete; renders nothing when there is no reason. */
export function CoverageLine({ reasons }: { reasons: readonly CoverageReasonKey[] }) {
  const t = useTranslations("onboarding");
  if (reasons.length === 0) return null;
  return (
    <div style={box}>
      <span>{t("coverage.prefix")}</span>
      <ul style={list}>
        {reasons.map((reason) => (
          <li key={reason}>{t(`coverage.${reason}`)}</li>
        ))}
      </ul>
    </div>
  );
}
