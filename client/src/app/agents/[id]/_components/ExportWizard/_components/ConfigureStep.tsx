"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { CiPostAs, CiPreflight } from "@devdigest/shared";
import { POST_AS_OPTIONS, TRIGGER_TYPES } from "../constants";
import { s } from "../styles";
import { ChoiceCard } from "./ChoiceCard";

/** Step 3: triggers (>= 1), provider secret states, "Post results as" and the merge-blocking hint (AC-21..AC-30). */
export function ConfigureStep({
  triggers,
  onToggle,
  postAs,
  onPostAs,
  preflight,
}: {
  triggers: string[];
  onToggle: (trigger: string) => void;
  postAs: CiPostAs;
  onPostAs: (v: CiPostAs) => void;
  preflight: CiPreflight | undefined;
}) {
  const t = useTranslations("ci.exportWizard");
  const secrets = preflight?.secrets ?? [];
  const notConfirmed = secrets.some((x) => x.state !== "configured");
  return (
    <>
      <fieldset style={s.group}>
        <legend style={s.legend}>{t("triggersLegend")}</legend>
        {TRIGGER_TYPES.map((type) => (
          <label key={type} style={s.row}>
            <input type="checkbox" checked={triggers.includes(type)} onChange={() => onToggle(type)} />
            {`pull_request:${type}`}
          </label>
        ))}
        {triggers.length === 0 && (
          <p role="alert" style={s.reason}>
            {t("triggerRequired")}
          </p>
        )}
      </fieldset>

      <section style={s.group}>
        <span style={s.legend}>{t("secretsLabel")}</span>
        {secrets.map((x) => (
          <div key={x.name} style={s.row}>
            <span className="mono">{x.name}</span>
            <Badge>{t(`secretState.${x.state}`)}</Badge>
          </div>
        ))}
        <div style={s.row}>
          <span className="mono">GITHUB_TOKEN</span>
          <span style={s.muted}>{t("githubTokenNote")}</span>
        </div>
        {notConfirmed && <p style={s.warn}>{t("secretWarning")}</p>}
      </section>

      <div role="radiogroup" aria-label={t("postResultsLabel")} style={s.group}>
        <span style={s.legend}>{t("postResultsLabel")}</span>
        {POST_AS_OPTIONS.map((o) => (
          <ChoiceCard
            key={o.value}
            checked={postAs === o.value}
            title={t(o.labelKey)}
            badge={o.value === "github_review" ? <Badge color="var(--ok)" bg="var(--ok-bg)">{t("recommended")}</Badge> : undefined}
            onSelect={() => onPostAs(o.value)}
          />
        ))}
        <p style={s.muted}>{t("postAsHelp")}</p>
      </div>

      <p style={s.muted}>{t("blockMergeDesc")}</p>
    </>
  );
}
