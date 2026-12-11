"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { AppShell } from "@/components/app-shell";
import { RepoNotFound } from "@/components/repo-not-found";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import { ProjectContextView } from "../ProjectContextView";

/** App-shell wrapper for /repos/:repoId/context (the view itself stays shell-free). */
export function ProjectContextScreen({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const { activeRepo } = useActiveRepo();
  const repoNotFound = useRepoNotFound(repoId);
  const repoName = activeRepo?.id === repoId ? activeRepo.full_name : repoId;
  const crumb = [{ label: repoName, mono: true }, { label: t("title") }];

  return (
    <AppShell crumb={crumb}>
      {repoNotFound ? <RepoNotFound /> : <ProjectContextView repoId={repoId} />}
    </AppShell>
  );
}
