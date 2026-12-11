"use client";

import React, { useId } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { s } from "./styles";

export type DocMode = "preview" | "edit";

/** Preview / Edit switch; `mode` is the mode actually shown. */
export function ModeToggle({
  mode,
  canEdit,
  showNotEditable,
  onChange,
  groupRef,
}: {
  mode: DocMode;
  canEdit: boolean;
  /** Document loaded but has no editable content (explains the disabled Edit). */
  showNotEditable: boolean;
  onChange: (mode: DocMode) => void;
  groupRef?: React.Ref<HTMLDivElement>;
}) {
  const t = useTranslations("context");
  const hintId = useId();
  return (
    <>
      <div ref={groupRef} role="group" aria-label={t("mode.label")} style={s.wrap}>
        <Button
          size="sm"
          kind="tertiary"
          active={mode === "preview"}
          aria-pressed={mode === "preview"}
          onClick={() => onChange("preview")}
        >
          {t("mode.preview")}
        </Button>
        <Button
          size="sm"
          kind="tertiary"
          data-mode="edit"
          active={mode === "edit"}
          aria-pressed={mode === "edit"}
          disabled={!canEdit}
          aria-describedby={showNotEditable ? hintId : undefined}
          onClick={() => onChange("edit")}
        >
          {t("mode.edit")}
        </Button>
      </div>
      {showNotEditable && (
        <span id={hintId} style={s.hint}>
          {t("editor.notEditable")}
        </span>
      )}
    </>
  );
}
