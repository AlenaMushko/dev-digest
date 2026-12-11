"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import { ContextDocList, type ContextDocListLabels } from "@/components/context-doc-list";
import { ADD_REPO_ROUTE } from "../../constants";
import { useContextTab } from "./useContextTab";
import { s } from "./styles";

/** Agent Editor → Context tab: attach project documents to the agent for the active repo. */
export function ContextTab({ agentId }: { agentId: string }) {
  const t = useTranslations("context");
  const tab = useContextTab(agentId);

  const labels: ContextDocListLabels = {
    filter: t("filter"),
    emptyTitle: t("empty.title"),
    emptyBody: t("empty.body"),
    loadError: t("loadError"),
    tokens: (count) => t("tokens", { count }),
    tokensPending: t("tokensPending"),
    viaSkill: (skill) => t("viaSkill", { skill }),
    skipped: t("skipped"),
    reason: { not_found: t("reason.not_found"), too_large: t("reason.too_large"), unreadable: t("reason.unreadable") },
    detach: t("detach"),
    showExcerpt: t("showExcerpt"),
    hideExcerpt: t("hideExcerpt"),
    tooLarge: t("tooLarge"),
    typeTag: {
      specs: t("typeTag.specs"),
      docs: t("typeTag.docs"),
      insights: t("typeTag.insights"),
      other: t("typeTag.other"),
    },
  };

  if (tab.noRepos) {
    return (
      <section style={s.wrap}>
        <p style={s.hint}>{t("noRepos")}</p>
        <Link href={ADD_REPO_ROUTE} style={s.link}>
          {t("addRepo")}
        </Link>
      </section>
    );
  }

  const ready = tab.status === "ready";
  return (
    <section style={s.wrap}>
      <div style={s.header}>
        <h2 style={s.h2}>{t("title")}</h2>
        {ready && <Badge color="var(--accent)" bg="var(--accent-bg)">{t("attachedOf", { n: tab.attachedCount, m: tab.documentCount })}</Badge>}
        {tab.status !== "error" && (
          <Badge color="var(--text-secondary)">
            {tab.totalTokens === null ? t("tokensPending") : t("tokens", { count: tab.totalTokens })}
          </Badge>
        )}
      </div>
      {tab.repo && <p style={s.hint}>{t("repoScopeHint", { repo: tab.repo.full_name })}</p>}
      <ContextDocList
        status={tab.status}
        rows={tab.rows}
        labels={labels}
        onRetry={tab.retry}
        onToggle={tab.handleToggle}
        onDetach={tab.handleDetach}
        onMove={tab.handleMove}
        onDrop={tab.handleDrop}
      />
    </section>
  );
}
