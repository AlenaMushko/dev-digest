/* Agent CI tab (AC-86..AC-90, AC-49, AC-54, AC-55, AC-82): where the agent runs in CI, its recent
   CI runs, "Fail CI on", "Update CI config" and the entry to the Export Wizard. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, ErrorState, Skeleton } from "@devdigest/ui";
import type { CiUpdateResult } from "@devdigest/shared";
import { CiRunsTable } from "@/components/ci-runs-table";
import { CiSyncBanner } from "@/components/ci-sync-banner";
import { useAgent } from "@/lib/hooks/agents";
import { useAgentCi, useCiSync, useCiUpdate } from "@/lib/hooks/ci";
import { ExportWizard } from "@/app/agents/[id]/_components/ExportWizard";
import { FailOnSelect } from "./_components/FailOnSelect";
import { InstallationsTable } from "./_components/InstallationsTable";
import { UpdateResults } from "./_components/UpdateResults";
import { activeCount, hasOutdated, liveInstallations } from "./helpers";
import { s } from "./styles";

export interface CiTabProps {
  agentId: string;
}

export function CiTab({ agentId }: CiTabProps) {
  const t = useTranslations("ci");
  const overview = useAgentCi(agentId);
  const { data: agent } = useAgent(agentId);
  const { status } = useCiSync();
  const update = useCiUpdate(agentId);
  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [updateResult, setUpdateResult] = React.useState<CiUpdateResult | null>(null);

  const installations = liveInstallations(overview.data?.installations ?? []);
  const runs = overview.data?.runs ?? [];
  const runUpdate = async () => {
    setUpdateResult(null);
    try {
      setUpdateResult(await update.mutateAsync());
    } catch {
      /* surfaced by the global mutation error toast */
    }
  };

  return (
    <div style={s.wrap}>
      <div style={s.header}>
        <h2 style={s.h2}>{t("ciTab.heading")}</h2>
        {overview.data && <span style={s.active}>{t("ciTab.activeIn", { count: activeCount(installations) })}</span>}
        {installations.length > 0 ? (
          <>
            <Button size="sm" loading={update.isPending} onClick={runUpdate}>
              {t("ciTab.updateCi")}
            </Button>
            <Button size="sm" kind="primary" icon="Plus" onClick={() => setWizardOpen(true)}>
              {t("ciTab.addRepository")}
            </Button>
          </>
        ) : (
          overview.data && (
            <Button size="sm" kind="primary" onClick={() => setWizardOpen(true)}>
              {t("ciTab.addToCi")}
            </Button>
          )
        )}
      </div>
      <p style={s.subtitle}>{t("ciTab.subtitle")}</p>

      <CiSyncBanner sync={status.data} />
      {hasOutdated(installations) && <p style={s.hint}>{t("ciTab.outdatedHint")}</p>}
      {updateResult && <UpdateResults result={updateResult} />}

      {overview.isPending && (
        <div aria-busy="true" style={{ display: "grid", gap: 8 }}>
          <Skeleton height={40} />
          <Skeleton height={40} />
        </div>
      )}
      {overview.isError && <ErrorState title={t("runs.errorTitle")} onRetry={() => overview.refetch()} />}
      {overview.data && (
        <>
          {installations.length > 0 ? (
            <section style={s.section}>
              <h3 style={s.h3}>{t("ciTab.installations")}</h3>
              <InstallationsTable installations={installations} />
            </section>
          ) : (
            <p style={s.subtitle}>{t("ciTab.noInstallations")}</p>
          )}
          {agent && (
            <section style={s.section}>
              <FailOnSelect agentId={agentId} value={agent.ci_fail_on} />
            </section>
          )}
          <section style={s.section}>
            <h3 style={s.h3}>{t("ciTab.runsHeading")}</h3>
            {runs.length > 0 ? <CiRunsTable runs={runs} showAgent={false} /> : <p style={s.subtitle}>{t("ciTab.noRuns")}</p>}
          </section>
        </>
      )}

      <ExportWizard agentId={agentId} agentName={agent?.name ?? ""} open={wizardOpen} onClose={() => setWizardOpen(false)} />
    </div>
  );
}
