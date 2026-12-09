"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { OnboardingFirstTasksSection } from "@devdigest/shared";
import { PathRow } from "../PathRow";

interface FirstTasksSectionProps {
  section: OnboardingFirstTasksSection;
  owner: string;
  name: string;
  /** Index snapshot sha; null → cited paths offer "Copy path". */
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

const ol: React.CSSProperties = { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 14 };
const titleRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" };
const title: React.CSSProperties = { fontWeight: 600, fontSize: 14 };
const desc: React.CSSProperties = { margin: "4px 0 6px", fontSize: 13, color: "var(--text-secondary)" };

/** First tasks: title, description, kind badge, and each cited path with Open (PathRow). */
export function FirstTasksSection({ section, owner, name, indexSha }: FirstTasksSectionProps) {
  if (section.status === "unavailable") return <StatusNote section={section} />;
  return (
    <div>
      <StatusNote section={section} />
      <ol style={ol}>
        {section.items.map((task) => (
          <li key={`${task.title}:${task.description}`}>
            <div style={titleRow}>
              <span style={title}>{task.title}</span>
              <Badge mono>{task.kind}</Badge>
            </div>
            <p style={desc}>{task.description}</p>
            {task.paths.map((p) => (
              <PathRow key={p} path={p} owner={owner} name={name} indexSha={indexSha} />
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}
