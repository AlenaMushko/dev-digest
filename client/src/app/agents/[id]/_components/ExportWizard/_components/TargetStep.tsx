"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import { TARGETS } from "../constants";
import { s } from "../styles";
import { ChoiceCard } from "./ChoiceCard";

/** Step 1: GitHub Actions (preselected), disabled "Coming soon" targets and the workspace repositories only (AC-2, AC-3). */
export function TargetStep({
  repos,
  repo,
  onRepo,
}: {
  repos: { id: string; full_name: string }[];
  repo: string | null;
  onRepo: (fullName: string) => void;
}) {
  const t = useTranslations("ci.exportWizard");
  return (
    <>
      <div role="radiogroup" aria-label={t("steps.target")} style={s.group}>
        {TARGETS.map((target) => (
          <ChoiceCard
            key={target.key}
            checked={target.key === "gha"}
            disabled={!target.enabled}
            title={t(`targets.${target.key}`)}
            badge={
              target.enabled ? (
                <Badge color="var(--ok)" bg="var(--ok-bg)">
                  {t("recommended")}
                </Badge>
              ) : (
                <Badge>{t("comingSoon")}</Badge>
              )
            }
            description={t(`targets.${target.key}Desc`)}
            onSelect={() => undefined}
          />
        ))}
      </div>
      <div role="radiogroup" aria-label={t("workspaceRepos")} style={s.group}>
        <span style={s.legend}>{t("repoLabel")}</span>
        {repos.length === 0 && <p style={s.muted}>{t("noRepos")}</p>}
        {repos.map((r) => (
          <ChoiceCard key={r.id} checked={repo === r.full_name} title={r.full_name} onSelect={() => onRepo(r.full_name)} />
        ))}
      </div>
    </>
  );
}
