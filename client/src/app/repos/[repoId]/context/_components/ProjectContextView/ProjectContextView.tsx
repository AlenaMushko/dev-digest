"use client";

import React, { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, EmptyState, ErrorState, Markdown, Skeleton } from "@devdigest/ui";
import type { SpecFile } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { useContextDocument, useContextUsage } from "@/lib/hooks/context";
import { useContextFiles, useRefreshRepo } from "@/lib/hooks/core";
import { useActiveRepo } from "@/lib/repo-context";
import { buildTree } from "./helpers";
import { DocumentEditor } from "./_components/DocumentEditor";
import { ModeToggle } from "./_components/ModeToggle";
import { useDocumentEditor } from "./useDocumentEditor";
import { s } from "./styles";

const SKELETON_KEYS = ["a", "b", "c", "d"] as const;

/** /repos/:repoId/context — document tree with a sanitized markdown preview and a plain-text editor. */
export function ProjectContextView({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const { activeRepo } = useActiveRepo();
  const [selected, setSelected] = useState<string | null>(null);
  const list = useContextFiles(repoId);
  const doc = useContextDocument(repoId, selected);
  const usage = useContextUsage(repoId, selected);
  const resync = useRefreshRepo();
  const editor = useDocumentEditor({ repoId, doc: doc.data, refetch: doc.refetch });
  const toggleRef = useRef<HTMLDivElement>(null);
  const prevMode = useRef(editor.mode);

  // Leaving Edit unmounts the focused Save/Cancel; hand focus to the visible Edit button (NFR-4).
  useEffect(() => {
    const leftEdit = prevMode.current === "edit" && editor.mode === "preview";
    prevMode.current = editor.mode;
    if (leftEdit && document.activeElement === document.body) {
      toggleRef.current?.querySelector<HTMLButtonElement>("button[data-mode=edit]")?.focus();
    }
  }, [editor.mode]);

  const notCloned = list.error instanceof ApiError && list.error.code === "repo_not_cloned";
  const handleSelect = (path: string) => {
    if (!editor.confirmDiscard()) return;
    editor.reset();
    setSelected(path);
  };
  const handleRefresh = () => {
    if (!editor.confirmDiscard()) return;
    editor.reset();
    list.refetch();
    if (selected) {
      doc.refetch();
      usage.refetch();
    }
  };

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div style={s.headerText}>
          <h1 style={s.h1}>{t("title")}</h1>
          {activeRepo && <div style={s.repo}>{activeRepo.full_name}</div>}
        </div>
        <div style={s.headerActions}>
          <Button icon="RefreshCw" onClick={handleRefresh} disabled={list.isFetching}>
            {t("refresh")}
          </Button>
        </div>
      </div>

      {list.isLoading ? (
        <div style={s.skeletons}>
          {SKELETON_KEYS.map((key) => (
            <Skeleton key={key} height={28} />
          ))}
        </div>
      ) : notCloned ? (
        <div style={s.notCloned}>
          <span style={{ flex: 1 }}>{t("notCloned")}</span>
          <Button icon="RefreshCw" loading={resync.isPending} onClick={() => resync.mutate(repoId)}>
            {resync.isPending ? t("resyncing") : t("resync")}
          </Button>
        </div>
      ) : list.isError ? (
        <ErrorState title={t("loadError")} onRetry={() => list.refetch()} />
      ) : (list.data ?? []).length === 0 ? (
        <EmptyState icon="FileText" title={t("empty.title")} body={t("empty.body")} />
      ) : (
        <div style={s.body}>
          <nav style={s.tree}>
            {buildTree<SpecFile>(list.data ?? []).map((group) => (
              <div key={group.dir}>
                {group.dir && <div style={s.dir}>{group.dir}</div>}
                {group.files.map(({ name, item }) => (
                  <button
                    key={item.path}
                    type="button"
                    style={{ ...s.row, ...(item.path === selected ? s.rowSelected : {}) }}
                    aria-pressed={item.path === selected}
                    onClick={() => handleSelect(item.path)}
                  >
                    <span style={s.rowName}>{name}</span>
                    <span style={s.rowMeta}>{t(`typeTag.${item.type}`)}</span>
                    <span style={s.rowMeta}>{t("tokens", { count: item.tokens })}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <section style={s.preview}>
            {!selected ? (
              <div style={s.hint}>{t("selectDocument")}</div>
            ) : (
              <>
                <div style={s.previewHead}>
                  <div style={s.previewPath}>{selected}</div>
                  {editor.isDirty && <span style={s.unsaved}>{t("editor.unsaved")}</span>}
                  <ModeToggle
                    groupRef={toggleRef}
                    mode={editor.mode}
                    canEdit={editor.canEdit}
                    showNotEditable={!!doc.data && !editor.canEdit}
                    onChange={(m) => (m === "edit" ? editor.enterEdit() : editor.enterPreview())}
                  />
                </div>
                {usage.data && (
                  <div style={s.usedBy}>
                    {t("usedBy", { agents: usage.data.agents, skills: usage.data.skills })}
                  </div>
                )}
                {doc.isLoading ? (
                  <Skeleton height={120} />
                ) : doc.isError ? (
                  <ErrorState title={t("editor.loadError")} onRetry={() => doc.refetch()} />
                ) : editor.mode === "edit" ? (
                  <DocumentEditor path={selected} editor={editor} />
                ) : (
                  <Markdown skipHtml>{editor.draft ?? editor.loadedText}</Markdown>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
