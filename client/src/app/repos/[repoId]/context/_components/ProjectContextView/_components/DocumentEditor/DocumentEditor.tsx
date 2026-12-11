"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, Textarea } from "@devdigest/ui";
import { useActiveRepo } from "@/lib/repo-context";
import { toKiB } from "../../helpers";
import type { useDocumentEditor } from "../../useDocumentEditor";
import { s } from "./styles";

const EDITOR_ROWS = 22;

/** Plain-text editor for one context document: notice, textarea, Save / Cancel, conflict banner. */
export function DocumentEditor({
  path,
  editor,
}: {
  path: string;
  editor: ReturnType<typeof useDocumentEditor>;
}) {
  const t = useTranslations("context");
  const { activeRepo } = useActiveRepo();
  return (
    <div style={s.wrap}>
      <div style={s.notice}>{t("editor.localOnlyNotice", { repo: activeRepo?.full_name ?? "" })}</div>
      <Textarea
        mono
        autoFocus
        rows={EDITOR_ROWS}
        ariaLabel={t("editor.label", { path })}
        value={editor.draft ?? editor.loadedText}
        onChange={editor.change}
        onKeyDown={editor.handleEditorKeyDown}
      />
      <div style={s.actions}>
        <Button kind="primary" onClick={editor.save} disabled={!editor.canSave}>
          {editor.isSaving ? t("editor.saving") : t("editor.save")}
        </Button>
        <Button onClick={editor.cancel}>{t("editor.cancel")}</Button>
        {editor.isTooLarge && (
          <span style={s.tooLarge}>{t("editor.tooLarge", { kib: toKiB(editor.bytes) })}</span>
        )}
      </div>
      {editor.conflict && (
        <div style={s.conflict}>
          <span style={s.conflictText}>{t("editor.conflict")}</span>
          <Button size="sm" onClick={editor.reloadLatest}>
            {t("editor.reloadLatest")}
          </Button>
          <Button size="sm" onClick={editor.copyDraft}>
            {t("editor.copyMyText")}
          </Button>
        </div>
      )}
    </div>
  );
}
