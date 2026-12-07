/* BlastRadiusCard — what a PR's changes could break: symbols in the changed files,
   their callers, affected endpoints and crons, read from the prebuilt index.
   All strings from the API are untrusted → rendered as plain text only. */
"use client";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import { ErrorState, SectionLabel, Skeleton } from "@devdigest/ui";
import { useBlastRadius } from "@/lib/hooks/blast";
import { useReindexRepoIntel } from "@/lib/hooks/repo-intel";
import { GraphOverlay } from "./_components/GraphOverlay";
import { StatsBar } from "./_components/StatsBar";
import { StateNotice } from "./_components/StateNotice";
import { TreeView } from "./_components/TreeView";
import { formatIndexedAt, resolveBlastState, shortSha } from "./helpers";
import { s } from "./styles";

interface BlastRadiusCardProps {
  repoId: string;
  number: number;
  repoFullName: string | null;
}

export function BlastRadiusCard({ repoId, number, repoFullName }: BlastRadiusCardProps) {
  const t = useTranslations("blast");
  const { data, isLoading, isError, refetch } = useBlastRadius(repoId, number);
  const reindex = useReindexRepoIntel(repoId);
  const [graphOpen, setGraphOpen] = useState(false);

  if (isLoading) {
    return (
      <section>
        <SectionLabel icon="Workflow">{t("title")}</SectionLabel>
        <Skeleton height={140} />
      </section>
    );
  }
  if (isError || !data) {
    return (
      <section>
        <SectionLabel icon="Workflow">{t("title")}</SectionLabel>
        <ErrorState title={t("loadErrorTitle")} body={t("loadErrorBody")} onRetry={() => refetch()} />
      </section>
    );
  }

  const state = resolveBlastState(data);
  const indexedAt = formatIndexedAt(data.indexed_at);
  return (
    <section>
      <SectionLabel icon="Workflow">{t("title")}</SectionLabel>
      <div style={s.card} data-testid="blast-card" data-state={state}>
        {state === "degraded" && (
          <StateNotice reason={data.reason ?? "no_data"} onReindex={reindex.start} reindexing={reindex.isRunning} />
        )}
        {state === "no_changed" && <StateNotice text={t("emptyChanged")} onReindex={reindex.start} reindexing={reindex.isRunning} />}
        {state === "no_callers" && <StateNotice text={t("noCallers", { count: data.changed_symbols.length })} onReindex={reindex.start} reindexing={reindex.isRunning} />}
        {(state === "ok" || (state === "degraded" && data.downstream.length > 0)) && (
          <>
            <div style={s.topBar}>
              <StatsBar stats={data.stats} />
              <button type="button" style={s.graphBtn} onClick={() => setGraphOpen(true)} aria-haspopup="dialog">
                {t("view.graph")}
              </button>
            </div>
            <div style={s.hint}>{t("changedHint", { count: data.changed_symbols.length })}</div>
            <TreeView blast={data} repoFullName={repoFullName} />
            {graphOpen && <GraphOverlay downstream={data.downstream} onClose={() => setGraphOpen(false)} />}
          </>
        )}
        {data.head_sha === null && <StateNotice text={t("filesUnverified")} />}
        {data.index_sha === null && state !== "degraded" && <StateNotice text={t("revisionUnknown")} />}
        {data.index_sha && (
          <div style={s.hint}>
            {t("indexedAt", { sha: shortSha(data.index_sha), time: indexedAt ?? "—" })}
          </div>
        )}
      </div>
    </section>
  );
}
