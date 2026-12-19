"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CiExportPreview, CiPreflight } from "@devdigest/shared";
import { DOCS_URL } from "../constants";
import { s } from "../styles";
import { ChoiceCard } from "./ChoiceCard";

export type InstallMode = "pr" | "zip";

/** Step 4: PR install or ZIP (AC-32), why an option is unavailable (AC-6, AC-7), obsolete paths and the trust notice (AC-100). */
export function InstallStep({
  repo,
  preflight,
  preview,
  mode,
  onMode,
  unsupported,
  canPr,
  replace,
  onReplace,
  branchConflict,
  reuseBranch,
  onReuseBranch,
  error,
  done,
  agentId,
}: {
  repo: string;
  preflight: CiPreflight | undefined;
  preview: CiExportPreview | undefined;
  mode: InstallMode;
  onMode: (m: InstallMode) => void;
  unsupported: boolean;
  canPr: boolean;
  replace: boolean;
  onReplace: (v: boolean) => void;
  branchConflict: boolean;
  reuseBranch: boolean;
  onReuseBranch: (v: boolean) => void;
  error: string | null;
  done: { kind: "pr" | "zip"; url: string | null } | null;
  agentId: string;
}) {
  const t = useTranslations("ci.exportWizard");
  const count = preview?.files.length ?? 0;
  const other = preflight?.existing_installation;
  const needsReplace = !!other && other.agent_id !== agentId;
  const obsolete = preview?.obsolete_paths ?? [];

  if (done) {
    return (
      <div role="status" style={{ display: "grid", gap: 8 }}>
        <strong>{done.kind === "pr" ? t("installed") : t("downloaded")}</strong>
        {done.kind === "pr" && <p style={s.muted}>{t("installedBody", { repo })}</p>}
        {done.url && /^https:\/\//i.test(done.url) && (
          <a href={done.url} target="_blank" rel="noopener noreferrer" style={s.link}>
            {t("openPr")}
          </a>
        )}
        {done.kind === "zip" && obsolete.length > 0 && <ObsoleteList paths={obsolete} />}
      </div>
    );
  }

  return (
    <>
      {unsupported && (
        <p role="alert" style={s.err}>
          {t("providerUnsupported")}
        </p>
      )}
      <div role="radiogroup" aria-label={t("steps.install")} style={s.group}>
        <ChoiceCard
          checked={mode === "pr"}
          disabled={unsupported || !canPr}
          title={t("installCardTitle")}
          badge={<span style={s.muted}>{t("recommended")}</span>}
          description={t("installCardBody", { repo, count })}
          reason={!unsupported && !canPr ? (preflight?.blocked_reason ?? t("reasonNoPat")) : undefined}
          onSelect={() => onMode("pr")}
        />
        <ChoiceCard
          checked={mode === "zip"}
          disabled={unsupported}
          title={t("installZipTitle")}
          description={t("installZipBody", { repo, count })}
          onSelect={() => onMode("zip")}
        />
      </div>

      {needsReplace && (
        <div style={s.warn}>
          <strong>{t("replaceTitle")}</strong>
          <p style={s.muted}>{t("replaceBody", { name: other?.agent_name ?? "" })}</p>
          <label style={s.row}>
            <input type="checkbox" checked={replace} onChange={(e) => onReplace(e.target.checked)} />
            {t("replaceConfirm")}
          </label>
        </div>
      )}
      {branchConflict && (
        <div style={s.warn}>
          <strong>{t("branchConflictTitle")}</strong>
          <p style={s.muted}>{t("branchConflictBody")}</p>
          <label style={s.row}>
            <input type="checkbox" checked={reuseBranch} onChange={(e) => onReuseBranch(e.target.checked)} />
            {t("reuseBranch")}
          </label>
        </div>
      )}
      {mode === "zip" && obsolete.length > 0 && <ObsoleteList paths={obsolete} />}
      {error && (
        <p role="alert" style={s.err}>
          {error}
        </p>
      )}
      <p style={s.muted}>{t("trustNotice")}</p>
      <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" style={s.link}>
        {t("docsLink")}
      </a>
    </>
  );
}

function ObsoleteList({ paths }: { paths: string[] }) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div style={s.warn}>
      <strong>{t("obsoleteTitle")}</strong>
      <p style={s.muted}>{t("obsoleteBody")}</p>
      <ul>
        {paths.map((p) => (
          <li key={p} className="mono">
            {p}
          </li>
        ))}
      </ul>
    </div>
  );
}
