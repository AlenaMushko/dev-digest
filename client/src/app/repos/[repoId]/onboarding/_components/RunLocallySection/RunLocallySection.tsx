"use client";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import type { OnboardingRunLocallySection } from "@devdigest/shared";
import { copyText } from "../../helpers";

interface RunLocallySectionProps {
  section: OnboardingRunLocallySection;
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

const ol: React.CSSProperties = { margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, minWidth: 0 };
const num: React.CSSProperties = { width: 18, flexShrink: 0, color: "var(--text-muted)", fontSize: 12.5, textAlign: "right" };
const code: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  padding: "6px 10px",
  borderRadius: 6,
  background: "var(--bg-elevated)",
  border: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontSize: 12.5,
  overflowWrap: "anywhere",
};
const comment: React.CSSProperties = { color: "var(--text-muted)" };
const status: React.CSSProperties = { fontSize: 12, color: "var(--text-muted)", flexShrink: 0 };

/** Numbered run commands in monospace; Copy writes the command only (never the # comment). */
export function RunLocallySection({ section }: RunLocallySectionProps) {
  const t = useTranslations("onboarding");
  const [feedback, setFeedback] = useState<{ id: string; kind: "copied" | "copyFailed" } | null>(null);

  const handleCopy = async (id: string, command: string) => {
    setFeedback({ id, kind: (await copyText(command)) ? "copied" : "copyFailed" });
  };

  if (section.status === "unavailable") return <StatusNote section={section} />;
  return (
    <div>
      <StatusNote section={section} />
      <ol style={ol}>
        {section.steps.map((step, i) => (
          <li key={step.id} style={row}>
            <span style={num}>{i + 1}.</span>
            <code style={code}>
              {step.command}
              {step.comment ? <span style={comment}>{` # ${step.comment}`}</span> : null}
            </code>
            <Button size="sm" kind="ghost" icon="Copy" aria-label={`${t("copy")}: ${step.command}`} onClick={() => handleCopy(step.id, step.command)}>
              {t("copy")}
            </Button>
            <span role="status" style={status}>
              {feedback?.id === step.id ? t(feedback.kind) : null}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
