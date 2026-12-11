"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { OnboardingCriticalPathsSection, OnboardingReadingPathSection } from "@devdigest/shared";
import { PathRow } from "../PathRow";

interface PathsSectionProps {
  section: OnboardingCriticalPathsSection | OnboardingReadingPathSection;
  owner: string;
  name: string;
  /** Index snapshot sha; null → critical-path rows offer "Copy path". */
  indexSha: string | null;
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

const ol: React.CSSProperties = { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10 };
const explanation: React.CSSProperties = { margin: "2px 0 0 26px", fontSize: 13, color: "var(--text-secondary)" };
const num: React.CSSProperties = { width: 18, flexShrink: 0, color: "var(--text-muted)", fontSize: 12.5, textAlign: "right" };
const mono: React.CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12.5, overflowWrap: "anywhere" };

/**
 * Numbered path list. Critical paths use PathRow (Open / Copy path); reading-path rows are plain
 * text with the explanation (S13).
 */
export function PathsSection({ section, owner, name, indexSha }: PathsSectionProps) {
  if (section.status === "unavailable") return <StatusNote section={section} />;
  const linked = section.kind === "critical_paths";
  return (
    <div>
      <StatusNote section={section} />
      <ol style={ol}>
        {section.items.map((item, i) => (
          <li key={item.id}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <span style={num}>{i + 1}.</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                {linked ? (
                  <PathRow path={item.path} owner={owner} name={name} indexSha={indexSha} />
                ) : (
                  <span style={mono} title={item.path}>
                    {item.path}
                  </span>
                )}
              </div>
            </div>
            {item.explanation ? <p style={explanation}>{item.explanation}</p> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
