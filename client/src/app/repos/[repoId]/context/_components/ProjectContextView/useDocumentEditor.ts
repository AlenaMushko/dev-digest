"use client";

import { useEffect, useState } from "react";
import type React from "react";
import { useTranslations } from "next-intl";
import type { SpecFile } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { useSaveContextDocument } from "@/lib/hooks/context";
import { notify } from "@/lib/toast";
import { CONFLICT_CODE, MAX_DOC_BYTES } from "./constants";
import { isSaveShortcut, normalizeEol, saveErrorKey, utf8ByteLength } from "./helpers";

interface EditorState {
  mode: "preview" | "edit";
  draft: string | null;
  conflict: boolean;
}

const INITIAL: EditorState = { mode: "preview", draft: null, conflict: false };

interface Options {
  repoId: string;
  /** The loaded document (`undefined` while loading or on error). */
  doc: SpecFile | undefined;
  /** Refetch of the document query (from `useContextDocument`). */
  refetch: () => unknown;
}

/** Edit-mode state of one context document: draft, dirty, save / cancel / conflict, unload guard. */
export function useDocumentEditor({ repoId, doc, refetch }: Options) {
  const t = useTranslations("context");
  const mutation = useSaveContextDocument(repoId);
  const [state, setState] = useState<EditorState>(INITIAL);

  const loadedText = normalizeEol(doc?.content ?? "");
  const canEdit = !!doc && doc.content != null && doc.content_hash != null;
  const text = state.draft ?? loadedText;
  const isDirty = state.draft !== null && state.draft !== loadedText;
  const bytes = utf8ByteLength(text);
  const isTooLarge = bytes > MAX_DOC_BYTES;
  const canSave = isDirty && !isTooLarge && !mutation.isPending;

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const reset = () => setState(INITIAL);
  const enterEdit = () => {
    if (canEdit) setState((s) => ({ ...s, mode: "edit", draft: s.draft ?? loadedText }));
  };
  const enterPreview = () => setState((s) => ({ ...s, mode: "preview" }));
  const change = (value: string) => setState((s) => ({ ...s, draft: normalizeEol(value) }));

  const save = () => {
    if (!canSave || !doc?.content_hash || state.draft === null) return;
    mutation.mutate(
      { path: doc.path, content: state.draft, expectedHash: doc.content_hash },
      {
        onSuccess: () => {
          reset();
          notify.success(t("editor.saved"));
        },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409 && err.code === CONFLICT_CODE) {
            setState((s) => ({ ...s, conflict: true }));
            return;
          }
          notify.error(t(saveErrorKey(err)));
        },
      },
    );
  };

  const confirmDiscard = () => !isDirty || window.confirm(t("editor.discardConfirm"));

  const reloadLatest = () => {
    if (!window.confirm(t("editor.discardConfirm"))) return;
    reset();
    refetch();
  };

  const copyDraft = () => {
    if (state.draft !== null) void navigator.clipboard?.writeText(state.draft);
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isSaveShortcut(e)) return;
    e.preventDefault();
    save();
  };

  return {
    mode: state.mode,
    draft: state.draft,
    conflict: state.conflict,
    loadedText,
    isDirty,
    bytes,
    isTooLarge,
    canEdit,
    canSave,
    isSaving: mutation.isPending,
    enterEdit,
    enterPreview,
    change,
    save,
    cancel: reset,
    reloadLatest,
    copyDraft,
    confirmDiscard,
    reset,
    handleEditorKeyDown,
  };
}
