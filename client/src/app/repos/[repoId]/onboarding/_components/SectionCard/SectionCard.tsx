"use client";

import React from "react";
import { Icon } from "@devdigest/ui";
import type { OnboardingSectionKind } from "@devdigest/shared";
import { sectionAnchorId } from "../../helpers";

interface SectionCardProps {
  kind: OnboardingSectionKind;
  title: string;
  expanded: boolean;
  onToggle: () => void;
  /** Optional status badge rendered next to the title. */
  badge?: React.ReactNode;
  children: React.ReactNode;
}

const card: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 8,
  background: "var(--bg-surface)",
  scrollMarginTop: 16,
};
const head: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  padding: "12px 14px",
  border: "none",
  background: "transparent",
  color: "var(--text-primary)",
  fontSize: 15,
  fontWeight: 600,
  textAlign: "left",
  cursor: "pointer",
};
const body: React.CSSProperties = { padding: "0 14px 14px" };

/** Collapsible section card: the header is a native button (Enter / Space toggle it). */
export function SectionCard({ kind, title, expanded, onToggle, badge, children }: SectionCardProps) {
  const id = sectionAnchorId(kind);
  const Chevron = expanded ? Icon.ChevronDown : Icon.ChevronRight;
  return (
    <section id={id} style={card}>
      <h2 style={{ margin: 0 }}>
        <button type="button" style={head} aria-expanded={expanded} aria-controls={`${id}-body`} onClick={onToggle}>
          <Chevron size={16} />
          <span>{title}</span>
          {badge}
        </button>
      </h2>
      <div id={`${id}-body`} style={body} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}
