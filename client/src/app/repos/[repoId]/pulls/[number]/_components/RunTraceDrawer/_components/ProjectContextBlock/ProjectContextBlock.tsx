/* ProjectContextBlock — the run's "Project Context — Attached Specs" snapshot:
   same row anatomy as PromptBlock plus an "untrusted" badge. Stored text is
   rendered as plain text only. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { ProjectContextSnapshot } from "@devdigest/shared";
import { Badge, Button, Icon, Modal } from "@devdigest/ui";
import { PROMPT_COLORS } from "../../constants";
import { s } from "../../styles";
import { PromptModalBody } from "../PromptModalBody";
import { copyText, modalText, skippedDocs } from "./helpers";

const miniBtnStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 4,
  borderRadius: 5,
  border: "1px solid var(--border)",
  background: "var(--bg-elevated)",
  color: "var(--text-muted)",
  cursor: "pointer",
};

export function ProjectContextBlock({ snapshot }: { snapshot: ProjectContextSnapshot }) {
  const t = useTranslations("runs");
  const tc = useTranslations("context");
  const [open, setOpen] = React.useState(false);
  const [full, setFull] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const joined = copyText(snapshot);
  const skipped = skippedDocs(snapshot);
  const copy = () => {
    void navigator.clipboard?.writeText(joined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div style={s.promptRow}>
      <div onClick={() => setOpen((o) => !o)} style={s.promptHead}>
        <span style={s.promptDot(PROMPT_COLORS.specs)} />
        <span style={s.promptLabel}>{t("trace.prompt.specs")}</span>
        <Badge color="var(--warn)">{t("trace.prompt.untrusted")}</Badge>
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            title={t("trace.prompt.copy")}
            aria-label={t("trace.prompt.copy")}
            onClick={(e) => {
              e.stopPropagation();
              copy();
            }}
            style={miniBtnStyle}
          >
            {copied ? <Icon.Check size={12} /> : <Icon.Copy size={12} />}
          </button>
          <button
            type="button"
            title={t("trace.prompt.fullscreen")}
            aria-label={t("trace.prompt.fullscreen")}
            onClick={(e) => {
              e.stopPropagation();
              setFull(true);
            }}
            style={miniBtnStyle}
          >
            <Icon.ExternalLink size={12} />
          </button>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {open ? t("trace.collapse") : t("trace.expand")}
          </span>
        </span>
      </div>
      {joined === "" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "6px 14px" }}>
          <span style={s.specsNone}>{t("trace.prompt.specsNone")}</span>
          {skipped.map((d) => (
            <span key={d.path} className="mono" style={{ fontSize: 12, color: "var(--warn)" }}>
              {t("trace.config.skippedDoc", { path: d.path, reason: d.reason ? t(`trace.reason.${d.reason}`) : "—" })}
            </span>
          ))}
        </div>
      ) : (
        open && (
          <pre className="mono" style={s.promptPre}>
            {joined}
          </pre>
        )
      )}
      {full && (
        <Modal
          width={1200}
          title={t("trace.prompt.specsModalTitle")}
          onClose={() => setFull(false)}
          footer={
            <Button kind="secondary" size="sm" icon={copied ? "Check" : "Copy"} onClick={copy}>
              {copied ? t("drawer.copied") : t("trace.prompt.copy")}
            </Button>
          }
        >
          <PromptModalBody
            text={modalText(snapshot, (count) => tc("tokens", { count }))}
            placeholder={t("trace.prompt.searchBlock")}
          />
        </Modal>
      )}
    </div>
  );
}
