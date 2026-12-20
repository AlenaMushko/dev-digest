/* /ci-runs — CI Runs page (AC-84, AC-85, AC-82, AC-83): every automated review that ran in CI,
   newest first, with loading / empty / error states, a sync banner and a Refresh button. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, EmptyState, ErrorState, Skeleton } from "@devdigest/ui";
import { CiRunsTable } from "@/components/ci-runs-table";
import { CiSyncBanner } from "@/components/ci-sync-banner";
import { useCiRuns, useCiSync } from "@/lib/hooks/ci";
import { s } from "./styles";

export function CiRunsView() {
  const t = useTranslations("ci");
  const runs = useCiRuns();
  const { status, sync } = useCiSync();
  const syncing = status.data?.status === "in_progress" || sync.isPending;

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div style={s.headerText}>
          <h1 style={s.h1}>{t("runs.title")}</h1>
          <p style={s.subtitle}>{t("runs.subtitle")}</p>
        </div>
        <span style={s.auto}>{t("runs.autoRefresh")}</span>
        <Button size="sm" icon="RefreshCw" disabled={syncing} onClick={() => sync.mutate()}>
          {syncing ? t("runs.refreshing") : t("runs.refresh")}
        </Button>
      </div>

      <CiSyncBanner sync={status.data} />

      {runs.isPending && (
        <div aria-busy="true" aria-label={t("runs.loading")} style={s.skeletons}>
          <Skeleton height={44} />
          <Skeleton height={44} />
          <Skeleton height={44} />
        </div>
      )}
      {runs.isError && <ErrorState title={t("runs.errorTitle")} onRetry={() => runs.refetch()} />}
      {!runs.isPending && !runs.isError && (runs.data?.length ?? 0) === 0 && (
        <EmptyState icon="Workflow" title={t("runs.emptyTitle")} body={t("runs.emptyBody")} />
      )}
      {!runs.isPending && !runs.isError && (runs.data?.length ?? 0) > 0 && (
        <>
          <CiRunsTable runs={runs.data!} showAgent />
          {runs.hasNextPage && (
            <div style={s.more}>
              <Button size="sm" onClick={() => runs.fetchNextPage()}>
                {t("runs.loadMore")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
