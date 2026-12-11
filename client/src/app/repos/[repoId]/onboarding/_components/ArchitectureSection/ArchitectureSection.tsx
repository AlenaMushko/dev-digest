"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Markdown } from "@devdigest/ui";
import type { OnboardingArchitectureSection } from "@devdigest/shared";
import { MermaidDiagram } from "@/components/mermaid-diagram";
import { componentStrokes, componentsLabelText } from "./helpers";

interface ArchitectureSectionProps {
  section: OnboardingArchitectureSection;
}

function StatusNote({ section }: { section: { status: "ok" | "degraded" | "unavailable"; reason: string | null } }) {
  const t = useTranslations("onboarding");
  if (section.status === "ok") return null;
  if (section.status === "degraded") {
    return (
      <div style={{ marginBottom: 10 }}>
        <Badge icon="AlertTriangle">{t("degraded", { reason: section.reason ?? t("unknownError") })}</Badge>
      </div>
    );
  }
  const key = section.reason ? `unavailable.${section.reason}` : null;
  return <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>{key && t.has(key) ? t(key) : t("unknownError")}</p>;
}

const list: React.CSSProperties = { margin: "12px 0 0", paddingLeft: 18, fontSize: 13.5, lineHeight: 1.5 };

/** Architecture card body: sanitized Markdown, statements as plain text, optional diagram (a failed render shows nothing). */
export function ArchitectureSection({ section }: ArchitectureSectionProps) {
  const t = useTranslations("onboarding");
  if (section.status === "unavailable") return <StatusNote section={section} />;
  // The server already renders every kept statement into body_md (AC-19); list only those it does not contain.
  const components = section.components?.length ? section.components : null;
  const extra = section.statements.filter((s) => !section.body_md.includes(s.text));
  return (
    <div>
      <StatusNote section={section} />
      <Markdown>{section.body_md}</Markdown>
      {extra.length > 0 && (
        <ul style={list}>
          {extra.map((s) => (
            <li key={`${s.type}:${s.text}`}>{s.text}</li>
          ))}
        </ul>
      )}
      {section.diagram ? (
        <div style={{ marginTop: 12 }}>
          <MermaidDiagram
            chart={section.diagram}
            nodeStroke={components ? componentStrokes(components) : undefined}
            ariaLabel={components ? t("architecture.diagramLabel", { components: componentsLabelText(components) }) : undefined}
          />
        </div>
      ) : null}
    </div>
  );
}
