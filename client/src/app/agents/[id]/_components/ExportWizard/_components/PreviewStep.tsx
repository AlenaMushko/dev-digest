"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, Skeleton } from "@devdigest/ui";
import type { CiExportPreview } from "@devdigest/shared";
import { WORKFLOW_PATH } from "../constants";
import { s } from "../styles";

/** Step 2: exactly the files the server returned (AC-10); only the workflow is editable (AC-20). */
export function PreviewStep({
  preview,
  loading,
  failed,
  onRetry,
  workflowText,
  edited,
  onEdit,
}: {
  preview: CiExportPreview | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  workflowText: string;
  edited: boolean;
  onEdit: (text: string) => void;
}) {
  const t = useTranslations("ci.exportWizard");
  if (failed) {
    return (
      <div role="alert" style={s.err}>
        {t("previewError")}{" "}
        <Button size="sm" onClick={onRetry}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  if (loading || !preview) {
    return (
      <div aria-busy="true" aria-label={t("loadingPreview")} style={{ display: "grid", gap: 8 }}>
        <Skeleton height={40} />
        <Skeleton height={40} />
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <span style={s.legend}>{t("filesToCreate")}</span>
      {preview.files.map((f) => (
        <div key={f.path} style={s.file}>
          <div style={s.filePath}>
            <span className="mono">{f.path}</span>
            {f.editable && <Badge>{t("editable")}</Badge>}
            {f.editable && edited && <Badge color="var(--warn)" bg="var(--warn-bg)">{t("edited")}</Badge>}
          </div>
          {f.editable && f.path === WORKFLOW_PATH ? (
            <textarea
              aria-label={t("workflowLabel", { path: f.path })}
              className="mono"
              spellCheck={false}
              value={workflowText}
              onChange={(e) => onEdit(e.target.value)}
              style={s.editor}
            />
          ) : (
            <pre className="mono" style={s.code}>
              {f.contents || "∅"}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
