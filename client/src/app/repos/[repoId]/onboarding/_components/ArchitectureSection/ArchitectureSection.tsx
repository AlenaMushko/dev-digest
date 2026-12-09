"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Markdown } from "@devdigest/ui";
import type { OnboardingArchitectureSection, OnboardingPathItem } from "@devdigest/shared";
import { MermaidDiagram } from "@/components/mermaid-diagram";

interface ArchitectureSectionProps {
  section: OnboardingArchitectureSection;
  /** Critical + reading-path items; the directory panel lists the ones under the clicked node. */
  paths?: OnboardingPathItem[];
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

const panel: React.CSSProperties = {
  marginTop: 10,
  padding: "10px 12px",
  border: "1px solid var(--accent)",
  borderRadius: 8,
  background: "var(--accent-bg)",
  fontSize: 13,
};
const panelRow: React.CSSProperties = { display: "flex", gap: 8, margin: "4px 0", alignItems: "baseline" };

/** Node label → top-level directory it stands for: the label is a directory name, or contains one that the ranked paths use. */
function dirOf(label: string, paths: OnboardingPathItem[]): string | null {
  const l = label.toLowerCase();
  const dirs = [...new Set(paths.filter((p) => p.path.includes("/")).map((p) => p.path.split("/")[0]!))];
  return dirs.find((d) => d.toLowerCase() === l) ?? dirs.find((d) => d.length > 1 && l.includes(d.toLowerCase())) ?? null;
}

/** What the tour already knows about the clicked directory: its key files and the statements that mention it. */
function DirPanel({
  label,
  paths,
  statements,
  onClose,
}: {
  label: string;
  paths: OnboardingPathItem[];
  statements: OnboardingArchitectureSection["statements"];
  onClose: () => void;
}) {
  const t = useTranslations("onboarding");
  const dir = dirOf(label, paths);
  const files = dir ? paths.filter((p) => p.path.startsWith(`${dir}/`)) : [];
  const needle = (dir ?? label).toLowerCase();
  const related = statements.filter((s) => s.text.toLowerCase().includes(needle));
  return (
    <div style={panel} role="region" aria-label={label}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>{t("dirPanel.title", { dir: dir ?? label })}</strong>
        <button type="button" onClick={onClose} aria-label={t("dirPanel.close")} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer" }}>
          ×
        </button>
      </div>
      {files.length === 0 && related.length === 0 ? <p style={{ margin: "6px 0 0", color: "var(--text-muted)" }}>{t("dirPanel.empty")}</p> : null}
      {files.map((f) => (
        <div key={f.id} style={panelRow}>
          <code>{f.path}</code>
          {f.explanation ? <span style={{ color: "var(--text-muted)" }}>— {f.explanation}</span> : null}
        </div>
      ))}
      {related.map((s) => (
        <p key={`${s.type}:${s.text}`} style={{ margin: "6px 0 0" }}>
          {s.text}
        </p>
      ))}
    </div>
  );
}

/** Architecture card body: sanitized Markdown, statements as plain text, optional diagram (a failed render shows nothing). */
export function ArchitectureSection({ section, paths = [] }: ArchitectureSectionProps) {
  const [selected, setSelected] = React.useState<string | null>(null);
  if (section.status === "unavailable") return <StatusNote section={section} />;
  // The server already renders every kept statement into body_md (AC-19); list only those it does not contain.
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
          <MermaidDiagram chart={section.diagram} interactive onNodeClick={setSelected} />
        </div>
      ) : null}
      {selected ? <DirPanel label={selected} paths={paths} statements={section.statements} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}
