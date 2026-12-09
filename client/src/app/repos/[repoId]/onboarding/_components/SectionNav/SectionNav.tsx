"use client";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import type { OnboardingSectionKind } from "@devdigest/shared";
import { SECTION_KINDS, sectionAnchorId } from "../../helpers";

interface SectionNavProps {
  /** Called when an entry is activated so the view can expand that section. */
  onSelect: (kind: OnboardingSectionKind) => void;
}

const nav: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2, alignSelf: "start" };
const label: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  padding: "0 8px 6px",
};
const entry: React.CSSProperties = {
  padding: "6px 8px",
  border: "none",
  borderRadius: 6,
  background: "transparent",
  color: "var(--text-secondary)",
  fontSize: 13,
  textAlign: "left",
  textDecoration: "none",
  cursor: "pointer",
};
const entryCurrent: React.CSSProperties = { background: "var(--bg-hover)", color: "var(--text-primary)" };

/** "ON THIS PAGE": five entries that scroll to, expand and mark a section. */
export function SectionNav({ onSelect }: SectionNavProps) {
  const t = useTranslations("onboarding");
  const [current, setCurrent] = useState<OnboardingSectionKind | null>(null);

  const handleSelect = (kind: OnboardingSectionKind) => {
    setCurrent(kind);
    onSelect(kind);
    document.getElementById(sectionAnchorId(kind))?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <nav aria-label={t("nav.label")} style={nav}>
      <div style={label} aria-hidden="true">
        {t("nav.label")}
      </div>
      {SECTION_KINDS.map((kind) => (
        <a
          key={kind}
          href={`#${sectionAnchorId(kind)}`}
          style={{ ...entry, ...(current === kind ? entryCurrent : {}) }}
          aria-current={current === kind ? "location" : undefined}
          onClick={() => handleSelect(kind)}
        >
          {t(`nav.${kind}`)}
        </a>
      ))}
    </nav>
  );
}
