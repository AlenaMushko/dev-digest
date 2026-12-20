/* ConfigureRunView — /repos/:repoId/multi-agent/new. Pick a PR and 1-8 agents,
   see history-based estimates, launch one multi-agent run. */
"use client";

import React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, Checkbox, EmptyState, Icon, SelectInput } from "@devdigest/ui";
import { agentAccent } from "@/lib/agent-palette";
import { useAgents } from "@/lib/hooks/agents";
import { usePulls } from "@/lib/hooks/core";
import { useMultiAgentLaunch, useRunEstimates } from "@/lib/hooks/multi-agent";
import { estimateTotals, runMode } from "@/lib/multi-agent";
import { formatDurationMs, formatUsd } from "@/lib/format";
import { s } from "./styles";

/** Most agents one multi-agent run accepts. */
const MAX_AGENTS = 8;

export type ConfigureRunViewProps = { repoId: string };

export function ConfigureRunView({ repoId }: ConfigureRunViewProps) {
  const t = useTranslations("runs");
  const router = useRouter();
  const params = useSearchParams();
  const { data: pulls } = usePulls(repoId);
  const agentsQuery = useAgents();
  const estimatesQuery = useRunEstimates();
  const launcher = useMultiAgentLaunch(repoId);

  const [chosenPr, setChosenPr] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());

  // The `pr` query value is untrusted: it only counts when it is a PR of this repo.
  const prParam = params.get("pr");
  const prList = pulls ?? [];
  const prId = chosenPr ?? (prParam && prList.some((p) => p.id === prParam) ? prParam : "");

  const agents = agentsQuery.data ?? [];
  const ids = agents.filter((a) => selected.has(a.id)).map((a) => a.id);
  const n = ids.length;
  const estimates = estimatesQuery.data;
  const estimateById = new Map((estimates?.agents ?? []).map((e) => [e.agent_id, e]));
  const approx = (value: string) => t("estimate.approx", { value });

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const cardEstimate = (agentId: string): string => {
    if (estimatesQuery.isLoading) return t("estimate.loading");
    if (estimatesQuery.isError) return "";
    const e = estimateById.get(agentId);
    const parts = [
      e?.avg_duration_ms != null ? approx(formatDurationMs(e.avg_duration_ms)) : null,
      e?.avg_cost_usd != null ? approx(formatUsd(e.avg_cost_usd)) : null,
    ].filter((p): p is string => p != null);
    return parts.length > 0 ? parts.join(" · ") : t("estimate.noData");
  };

  const totals = estimates
    ? estimateTotals({
        agents: estimates.agents,
        selectedIds: ids,
        concurrencyLimit: estimates.concurrency_limit,
        globalConcurrencyLimit: estimates.global_concurrency_limit,
      })
    : null;
  const mode = estimates ? runMode(n, estimates.concurrency_limit, estimates.global_concurrency_limit) : null;

  const canRun = prId !== "" && n >= 1 && n <= MAX_AGENTS && !launcher.isPending;

  return (
    <div style={s.root}>
      <h1 style={s.h1}>{t("page.configureTitle")}</h1>

      <section style={s.section}>
        <span style={s.sectionTitle}>{t("page.selectPr")}</span>
        <SelectInput
          mono={false}
          value={prId}
          onChange={(v) => setChosenPr(v)}
          options={[
            { value: "", label: t("page.selectPr") },
            ...prList.flatMap((p) =>
              p.id ? [{ value: p.id, label: t("page.prItem", { number: p.number, title: p.title }) }] : [],
            ),
          ]}
        />
      </section>

      <section style={s.section}>
        <div style={s.sectionHead}>
          <span style={s.sectionTitle}>{t("page.agentsCount", { count: agents.length })}</span>
          {prId !== "" && agents.length > 0 && (
            <Button kind="ghost" size="sm" onClick={() => setSelected(new Set(agents.map((a) => a.id)))}>
              {t("page.selectAll")}
            </Button>
          )}
        </div>
        {estimatesQuery.isError && (
          <div role="alert" style={s.alert}>
            <span>{t("errors.loadFailed")}</span>
            <Button kind="secondary" size="sm" onClick={() => void estimatesQuery.refetch()}>
              {t("errors.retry")}
            </Button>
          </div>
        )}
        {prId === "" ? (
          <span style={s.muted}>{t("page.pickPrFirst")}</span>
        ) : agentsQuery.isSuccess && agents.length === 0 ? (
          <EmptyState
            icon="Cpu"
            title={t("page.noAgents.title")}
            body={t("page.noAgents.body")}
            cta={t("page.noAgents.cta")}
            onCta={() => router.push("/agents")}
          />
        ) : (
          <div style={s.cards}>
            {agents.map((a, i) => {
              const accent = agentAccent(i);
              const AccentIcon = Icon[accent.icon];
              const on = selected.has(a.id);
              return (
              <div key={a.id} style={s.card(on ? accent : null)}>
                <Checkbox
                  checked={selected.has(a.id)}
                  onChange={(v) => toggle(a.id, v)}
                  label={
                    <span style={s.cardRow}>
                      <span style={s.iconTile(accent)} aria-hidden="true">
                        <AccentIcon size={16} />
                      </span>
                      <span style={s.cardBody}>
                        <span style={s.name}>{a.name}</span>
                        {a.description && <span style={s.desc}>{a.description}</span>}
                        <span style={s.estimate} title={t("estimate.scope")}>
                          {cardEstimate(a.id)}
                        </span>
                      </span>
                    </span>
                  }
                />
              </div>
              );
            })}
          </div>
        )}
      </section>

      <div style={s.footer}>
        <Button
          kind="primary"
          icon="Sparkles"
          loading={launcher.isPending}
          disabled={!canRun}
          onClick={() => void launcher.launch(prId, ids)}
        >
          {t("picker.run", { count: n })}
        </Button>
        {launcher.canRetry && (
          <Button kind="secondary" onClick={() => void launcher.retry()}>
            {t("errors.retry")}
          </Button>
        )}
        {n > 0 && totals && (
          <div style={s.totals}>
            {totals.cost_status === "unknown" && totals.duration_status === "unknown" ? (
              <span>{t("estimate.noData")}</span>
            ) : (
              <>
                {totals.cost_usd != null && (
                  <span>
                    {approx(formatUsd(totals.cost_usd))}
                    {totals.cost_status === "partial" &&
                      ` ${t("estimate.costPartial", { known: totals.cost_known, total: n })}`}
                  </span>
                )}
                <span>
                  {totals.duration_ms != null ? approx(formatDurationMs(totals.duration_ms)) : t("estimate.durationUnknown")}
                </span>
              </>
            )}
            {mode?.key && <span>{t(`page.${mode.key}`, { limit: mode.limit })}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
