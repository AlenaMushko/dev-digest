"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, Checkbox, Icon, Modal, TextInput, Textarea } from "@devdigest/ui";
import { ExpectationSchema, type EvalCase, type EvalCaseDraft, type EvalInputFile } from "@devdigest/shared";
import { useEvalRun, useSaveEvalCase, useStartEvalRun } from "@/lib/hooks/eval";
import { isActiveStatus, usd } from "../format";

export interface EvalCaseModalProps {
  agentId: string;
  /** A saved case to edit; omit for a new or finding-made case. */
  evalCase?: EvalCase | null;
  /** Unsaved draft built from a finding (prefills the form). */
  draft?: EvalCaseDraft | null;
  /** Finding the draft came from; sent as `source_finding_id` on Save. */
  findingId?: string | null;
  onClose: () => void;
  onSaved?: (saved: EvalCase) => void;
  /** Called when the draft's `existing_case_id` offer is taken. */
  onOpenExisting?: (caseId: string) => void;
}

type Tab = "diff" | "files" | "meta";

const SKELETON = { expect: "must_find", file: "", start_line: 1, severity: "WARNING", category: "security", title: "" };

/** Parses the editor text; `null` when it is not a valid array of expectations (AC-4, AC-39). */
function parseExpectations(text: string): unknown[] | null {
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return null;
    return v.every((e) => ExpectationSchema.safeParse(e).success) ? v : null;
  } catch {
    return null;
  }
}

const s = {
  body: { padding: "18px 24px", display: "flex", flexDirection: "column", gap: 16 } as const,
  label: { fontSize: 13, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 6, display: "block" } as const,
  tabs: { display: "flex", gap: 2, borderBottom: "1px solid var(--border)" } as const,
  tab: (on: boolean) =>
    ({
      padding: "8px 14px",
      border: "none",
      background: "transparent",
      cursor: "pointer",
      fontSize: 13,
      fontWeight: on ? 600 : 500,
      color: on ? "var(--text-primary)" : "var(--text-secondary)",
      borderBottom: "2px solid " + (on ? "var(--accent)" : "transparent"),
      marginBottom: -1,
    }) as const,
  note: (color: string) =>
    ({ display: "flex", gap: 8, alignItems: "flex-start", padding: "9px 12px", borderRadius: 7, border: `1px solid ${color}`, fontSize: 13, lineHeight: 1.45 }) as const,
  badge: (ok: boolean) =>
    ({ fontSize: 12, fontWeight: 600, color: ok ? "var(--ok)" : "var(--crit)", display: "inline-flex", alignItems: "center", gap: 4 }) as const,
  footer: { display: "flex", alignItems: "center", gap: 10, justifyContent: "flex-end" } as const,
  strip: (ok: boolean) =>
    ({ display: "flex", gap: 10, alignItems: "center", padding: "9px 12px", borderRadius: 7, border: `1px solid ${ok ? "var(--ok)" : "var(--crit)"}`, fontSize: 13 }) as const,
  fileBox: { border: "1px solid var(--border)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 } as const,
};

/** Case editor (design 7, without "Run on save"): one Save path for hand-made and finding-made cases. */
export function EvalCaseModal({ agentId, evalCase, draft, findingId, onClose, onSaved, onOpenExisting }: EvalCaseModalProps): React.ReactElement {
  const t = useTranslations("eval");
  const src = evalCase ?? draft ?? null;
  const [name, setName] = React.useState(src?.name ?? "");
  const [diff, setDiff] = React.useState(src?.input_diff ?? "");
  const [files, setFiles] = React.useState<EvalInputFile[]>(src?.input_files ?? []);
  const [prTitle, setPrTitle] = React.useState(String(src?.input_meta?.pr_title ?? ""));
  const [prBody, setPrBody] = React.useState(String(src?.input_meta?.pr_body ?? ""));
  const [json, setJson] = React.useState(JSON.stringify(src?.expected_output ?? [], null, 2));
  const [tab, setTab] = React.useState<Tab>("diff");
  const [staleOk, setStaleOk] = React.useState(false);
  const [runId, setRunId] = React.useState<string | null>(null);
  // AC-48: secrets masked by the server on Save are reported before the modal closes.
  const [savedMasked, setSavedMasked] = React.useState(0);

  const save = useSaveEvalCase();
  const start = useStartEvalRun(agentId);
  const run = useEvalRun(runId);

  const expectations = parseExpectations(json);
  const jsonValid = expectations !== null;
  const stale = !evalCase && !!draft?.stale_diff;
  const mustNotFlag = !evalCase && !!draft && !!findingId && (draft.expected_output[0]?.expect === "must_not_flag");
  const sumCounts = (m: Record<string, number> | undefined) => Object.values(m ?? {}).reduce((a, b) => a + b, 0);
  const redacted = Math.max(draft ? sumCounts(draft.redactions) : 0, savedMasked);
  const existingId = !evalCase ? draft?.existing_case_id ?? null : null;
  const canSave = jsonValid && name.trim().length > 0 && (!stale || staleOk) && !save.isPending && savedMasked === 0;

  const submit = () => {
    if (!canSave || !expectations) return;
    const meta = prTitle || prBody ? { pr_title: prTitle, pr_body: prBody } : null;
    const input = {
      name: name.trim(),
      input_diff: diff,
      input_files: files.length ? files : null,
      input_meta: meta,
      expected_output: expectations as never,
      ...(findingId && !evalCase ? { source_finding_id: findingId } : {}),
      ...(stale && staleOk ? { confirm_stale: true } : {}),
    };
    save.mutate(
      { agentId, ...(evalCase ? { caseId: evalCase.id } : {}), input },
      {
        onSuccess: (r) => {
          if (r?.case) onSaved?.(r.case);
          const masked = sumCounts(r?.redactions);
          if (masked > 0) setSavedMasked(masked);
          else onClose();
        },
      },
    );
  };

  const runCase = () => {
    if (!evalCase) return;
    start.mutate({ case_id: evalCase.id }, { onSuccess: (r) => setRunId(r.run_id) });
  };

  const addSkeleton = () => {
    const base = Array.isArray(safeParse(json)) ? (safeParse(json) as unknown[]) : [];
    setJson(JSON.stringify([...base, SKELETON], null, 2));
  };

  const result = evalCase ? run.data?.results?.find((r) => r.case_id === evalCase.id) : undefined;
  const running = (!!runId && !run.data) || isActiveStatus(run.data?.status) || start.isPending;

  const tabs: { key: Tab; label: string }[] = [
    { key: "diff", label: t("caseModal.tabs.diff") },
    { key: "files", label: t("caseModal.tabs.files") },
    { key: "meta", label: t("caseModal.tabs.prMeta") },
  ];

  return (
    <Modal
      width={900}
      title={evalCase || name ? t("caseModal.title", { name: name || evalCase?.name || "" }) : t("caseModal.titleNew")}
      subtitle={t("caseModal.subtitle")}
      onClose={onClose}
      footer={
        <div style={s.footer}>
          {save.isError && (
            <span role="alert" style={{ marginRight: "auto", color: "var(--crit)", fontSize: 13 }}>
              {t("caseModal.saveError", { message: save.error?.message ?? "" })}
            </span>
          )}
          <Button kind="ghost" onClick={onClose}>
            {savedMasked > 0 ? t("caseModal.close") : t("caseModal.cancel")}
          </Button>
          <Button kind="secondary" icon="Play" disabled={!evalCase || running} onClick={runCase}>
            {running && evalCase ? t("caseModal.running") : t("caseModal.runCase")}
          </Button>
          <Button kind="primary" icon="Check" disabled={!canSave} onClick={submit}>
            {t("caseModal.save")}
          </Button>
        </div>
      }
    >
      <div style={s.body}>
        {existingId && (
          <div style={s.note("var(--accent)")}>
            <span style={{ flex: 1 }}>{t("caseModal.existing")}</span>
            <Button kind="secondary" size="sm" onClick={() => onOpenExisting?.(existingId)}>
              {t("caseModal.openExisting")}
            </Button>
          </div>
        )}
        {mustNotFlag && (
          <div style={s.note("var(--border-strong)")}>
            <Icon.AlertTriangle size={14} />
            <span>{t("caseModal.mustNotFlag")}</span>
          </div>
        )}
        {stale && (
          <div style={s.note("var(--warn)")}>
            <Icon.AlertTriangle size={14} />
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <span>{t("caseModal.stale.warning")}</span>
              <Checkbox checked={staleOk} onChange={setStaleOk} label={t("caseModal.stale.confirm")} />
            </div>
          </div>
        )}
        {redacted > 0 && (
          <div style={s.note("var(--border-strong)")}>
            <Icon.Shield size={14} />
            <span>{t("caseModal.redacted", { count: redacted })}</span>
          </div>
        )}

        <div>
          <label style={s.label} htmlFor="eval-case-name">
            {t("caseModal.name")}
          </label>
          <TextInput id="eval-case-name" value={name} onChange={setName} mono />
        </div>

        <div>
          <span style={s.label}>{t("caseModal.input")}</span>
          <div role="tablist" style={s.tabs}>
            {tabs.map((tb) => (
              <button key={tb.key} role="tab" aria-selected={tab === tb.key} style={s.tab(tab === tb.key)} onClick={() => setTab(tb.key)}>
                {tb.label}
              </button>
            ))}
          </div>
          <div style={{ paddingTop: 12 }}>
            {tab === "diff" && (
              <Textarea value={diff} onChange={setDiff} rows={10} mono ariaLabel={t("caseModal.diffLabel")} placeholder={t("caseModal.diffPlaceholder")} />
            )}
            {tab === "files" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{t("caseModal.files.notSent")}</div>
                {files.length === 0 && <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>{t("caseModal.files.empty")}</div>}
                {files.map((f, i) => (
                  <div key={i} style={s.fileBox}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <div style={{ flex: 1 }}>
                        <TextInput
                          value={f.path}
                          mono
                          aria-label={t("caseModal.files.path")}
                          onChange={(v) => setFiles((cur) => cur.map((x, j) => (j === i ? { ...x, path: v } : x)))}
                        />
                      </div>
                      <Button kind="ghost" size="sm" icon="Trash" aria-label={t("caseModal.files.remove")} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} />
                    </div>
                    <Textarea
                      value={f.content}
                      mono
                      rows={5}
                      ariaLabel={t("caseModal.files.content")}
                      onChange={(v) => setFiles((cur) => cur.map((x, j) => (j === i ? { ...x, content: v } : x)))}
                    />
                  </div>
                ))}
                <div>
                  <Button kind="secondary" size="sm" icon="Plus" onClick={() => setFiles((cur) => [...cur, { path: "", content: "" }])}>
                    {t("caseModal.files.add")}
                  </Button>
                </div>
              </div>
            )}
            {tab === "meta" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div>
                  <label style={s.label} htmlFor="eval-pr-title">
                    {t("caseModal.prTitle")}
                  </label>
                  <TextInput id="eval-pr-title" value={prTitle} onChange={setPrTitle} />
                </div>
                <div>
                  <Textarea value={prBody} onChange={setPrBody} rows={5} ariaLabel={t("caseModal.prBody")} />
                </div>
              </div>
            )}
          </div>
        </div>

        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <span style={{ ...s.label, marginBottom: 0 }}>{t("caseModal.expected")}</span>
            <span style={s.badge(jsonValid)}>
              {jsonValid ? <Icon.Check size={12} /> : <Icon.X size={12} />}
              {jsonValid ? t("caseModal.validJson") : t("caseModal.invalidJson")}
            </span>
            <span style={{ marginLeft: "auto" }}>
              <Button kind="ghost" size="sm" icon="Plus" onClick={addSkeleton}>
                {t("caseModal.skeleton")}
              </Button>
            </span>
          </div>
          <Textarea value={json} onChange={setJson} rows={9} mono ariaLabel={t("caseModal.expected")} />
        </div>

        {!result && run.data?.status === "failed" && (
          <div role="alert" style={s.strip(false)}>
            <Icon.X size={14} />
            <span>{t("caseModal.runFailed", { message: run.data.error ?? "" })}</span>
          </div>
        )}
        {result && (
          <div style={s.strip(result.status === "pass")}>
            {result.status === "pass" ? <Icon.Check size={14} /> : <Icon.X size={14} />}
            <strong>
              {result.status === "pass" ? t("caseModal.lastPassed") : result.status === "fail" ? t("caseModal.lastFailed") : t("caseModal.lastErrored")}
            </strong>
            <span>{t("caseModal.lastResult", { expected: result.expected, got: result.got })}</span>
            {result.duration_ms !== null && <span>{`${(result.duration_ms / 1000).toFixed(1)}s`}</span>}
            {usd(result.cost_usd) && <span>{usd(result.cost_usd)}</span>}
          </div>
        )}
      </div>
    </Modal>
  );
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
