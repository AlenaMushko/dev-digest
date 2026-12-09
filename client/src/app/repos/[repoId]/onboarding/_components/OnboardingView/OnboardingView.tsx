/* /repos/:repoId/onboarding — the Onboarding Tour: five collapsible section cards with a
   "On this page" nav, Regenerate (with cooldown), Share link and every status of the state matrix.
   Polling lives in useOnboarding (2 s while queued/running). The app shell is added by page.tsx. */
"use client";

import React, { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge, Button, ErrorState, Skeleton } from "@devdigest/ui";
import { RepoNotFound } from "@/components/repo-not-found";
import { ApiError } from "@/lib/api";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import { useGenerateOnboarding, useOnboarding } from "@/lib/hooks/onboarding";
import { useRepoIntelStatus, useResyncRepoIntel } from "@/lib/hooks/repo-intel";
import { SECTION_KINDS, copyText, coverageReasons, subtitleFor } from "../../helpers";
import { ArchitectureSection } from "../ArchitectureSection";
import { CoverageLine } from "../CoverageLine";
import { FirstTasksSection } from "../FirstTasksSection";
import { PathsSection } from "../PathsSection";
import { RunLocallySection } from "../RunLocallySection";
import { SectionCard } from "../SectionCard";
import { SectionNav } from "../SectionNav";
import { s } from "./styles";
import { useCountdown } from "./useCountdown";

type SectionKind = (typeof SECTION_KINDS)[number];
const SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;

function cooldownSeconds(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== "onboarding_cooldown") return null;
  const secs = (error.details as { retry_after_seconds?: unknown } | undefined)?.retry_after_seconds;
  return typeof secs === "number" && secs > 0 ? secs : null;
}

export function OnboardingView({ repoId }: { repoId: string }) {
  const t = useTranslations("onboarding");
  const locale = useLocale();
  const { activeRepo } = useActiveRepo();
  const repoNotFound = useRepoNotFound(repoId);
  const query = useOnboarding(repoId);
  const generate = useGenerateOnboarding(repoId);
  const resync = useResyncRepoIntel(repoId);
  const data = query.data;
  const tour = data?.tour ?? null;
  const gen = data?.latest_generation ?? null;
  const neverGenerated = !!data && !tour && !gen;
  // The index hint is only needed before the first generation.
  const indexState = useRepoIntelStatus(neverGenerated ? repoId : null);

  const [collapsed, setCollapsed] = useState<ReadonlySet<SectionKind>>(new Set());
  const [shareFeedback, setShareFeedback] = useState<"shareCopied" | "copyFailed" | null>(null);
  const [errorDeadline, setErrorDeadline] = useState<number | null>(null);

  const serverDeadline =
    data?.cooldown_retry_after_seconds != null ? query.dataUpdatedAt + data.cooldown_retry_after_seconds * 1000 : null;
  const remaining = useCountdown(Math.max(serverDeadline ?? 0, errorDeadline ?? 0) || null);

  if (repoNotFound || (query.error instanceof ApiError && query.error.status === 404)) return <RepoNotFound />;
  if (query.isError && !data) {
    return (
      <div style={s.pageSingle}>
        <ErrorState title={t("loadError.title")} onRetry={() => query.refetch()} />
      </div>
    );
  }
  if (!data) {
    return (
      <div style={s.pageSingle}>
        <div style={s.skeletons}>
          {SKELETON_KEYS.map((key) => (
            <Skeleton key={key} height={96} />
          ))}
        </div>
      </div>
    );
  }

  const inFlight = gen?.status === "queued" || gen?.status === "running";
  const generating = inFlight || generate.isPending;
  const notCloned = generate.error instanceof ApiError && generate.error.code === "repo_not_cloned";
  const repoName = activeRepo?.id === repoId ? (activeRepo.full_name.split("/").pop() ?? repoId) : repoId;
  const [owner = "", name = ""] = activeRepo?.id === repoId ? activeRepo.full_name.split("/") : [];
  const indexNotReady = neverGenerated && (indexState.isError || (!!indexState.data && indexState.data.status !== "full"));

  const handleGenerate = () => {
    setErrorDeadline(null);
    generate.mutate(undefined, {
      onError: (error) => {
        const secs = cooldownSeconds(error);
        if (secs) setErrorDeadline(Date.now() + secs * 1000);
      },
    });
  };
  const handleShare = async () => {
    const url = `${window.location.origin}/repos/${encodeURIComponent(repoId)}/onboarding`;
    setShareFeedback((await copyText(url)) ? "shareCopied" : "copyFailed");
  };
  const handleResync = () => resync.mutate(undefined, { onSuccess: () => generate.reset() });
  const toggle = (kind: SectionKind) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });
  const expand = (kind: SectionKind) =>
    setCollapsed((prev) => {
      if (!prev.has(kind)) return prev;
      const next = new Set(prev);
      next.delete(kind);
      return next;
    });

  const regenerateLabel = generating
    ? t("regenerating")
    : remaining > 0
      ? t("regenerateIn", { seconds: remaining })
      : t("regenerate");
  const failedMessage =
    gen?.status === "failed" ? (gen.error && t.has(`error.${gen.error}`) ? t(`error.${gen.error}`) : t("unknownError")) : null;
  const reasons = tour ? coverageReasons(tour.json, tour.coverage) : [];

  const sections = tour
    ? (() => {
        const [arch, critical, run, reading, tasks] = tour.json.sections;
        const sha = tour.index_sha;
        const repoKnown = owner !== "" && name !== "";
        const linkSha = repoKnown ? sha : null;
        return [
          { kind: "architecture", node: <ArchitectureSection section={arch} paths={[...critical.items, ...reading.items]} /> },
          { kind: "critical_paths", node: <PathsSection section={critical} owner={owner} name={name} indexSha={linkSha} /> },
          { kind: "run_locally", node: <RunLocallySection section={run} /> },
          { kind: "reading_path", node: <PathsSection section={reading} owner={owner} name={name} indexSha={linkSha} /> },
          { kind: "first_tasks", node: <FirstTasksSection section={tasks} owner={owner} name={name} indexSha={linkSha} /> },
        ] as const;
      })()
    : [];

  return (
    <div style={s.page}>
      <div style={s.navCol}>
        <SectionNav onSelect={expand} />
      </div>
      <div style={s.main}>
        <div style={s.header}>
          <div style={s.headerText}>
            <h1 style={s.h1}>{t("title", { repo: repoName })}</h1>
            {tour && (
              <div style={s.subtitle}>
                {subtitleFor(tour.coverage, tour.generated_at, (key, values) => t(key, values), { locale })}
              </div>
            )}
          </div>
          <div style={s.headerActions}>
            {(tour || inFlight) && (
              <Button icon="RefreshCw" onClick={handleGenerate} disabled={generating || remaining > 0}>
                {regenerateLabel}
              </Button>
            )}
            <Button icon="Link" kind="secondary" onClick={handleShare}>
              {t("share")}
            </Button>
          </div>
        </div>
        <div style={s.feedback} role="status">
          {shareFeedback ? t(shareFeedback) : null}
        </div>

        {tour && data.stale && (
          <div>
            <Badge icon="AlertTriangle">{t("stale")}</Badge>
          </div>
        )}
        {failedMessage && (
          <div style={s.banner} role="alert">
            <span style={s.bannerText}>{failedMessage}</span>
          </div>
        )}
        <CoverageLine reasons={reasons} />

        {tour ? (
          <div style={s.cards}>
            {sections.map(({ kind, node }) => (
              <SectionCard
                key={kind}
                kind={kind}
                title={t(`section.${kind}.title`)}
                expanded={!collapsed.has(kind)}
                onToggle={() => toggle(kind)}
              >
                {node}
              </SectionCard>
            ))}
          </div>
        ) : (
          !inFlight && (
            <div style={s.generate}>
              <h2 style={s.generateTitle}>{t("generate.title")}</h2>
              <p style={s.generateBody}>{t("generate.body")}</p>
              {indexNotReady && <p style={s.generateBody}>{t("indexNotReady")}</p>}
              {notCloned ? (
                <div style={s.banner}>
                  <span style={s.bannerText}>{t("notCloned")}</span>
                  <Button icon="RefreshCw" loading={resync.isPending} onClick={handleResync}>
                    {t("resync")}
                  </Button>
                </div>
              ) : (
                <Button onClick={handleGenerate} disabled={generating || remaining > 0} loading={generate.isPending}>
                  {generate.isPending ? t("generate.generating") : t("generate.cta")}
                </Button>
              )}
            </div>
          )
        )}
        {!tour && inFlight && <div style={s.generateBody}>{t("generate.generating")}</div>}
      </div>
    </div>
  );
}
