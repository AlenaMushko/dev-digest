"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { useRepos } from "@/lib/hooks/core";
import { useCiExport, useCiExportZip, useCiPreflight, useCiPreview } from "@/lib/hooks/ci";
import type { CiPostAs } from "@devdigest/shared";
import { DEFAULT_TRIGGERS, STEPS, TRIGGER_TYPES } from "./constants";
import { buildInput, downloadBlob, errorCodeOf, toggleTrigger, workflowOf, type WizardOptions } from "./helpers";
import type { InstallMode } from "./_components/InstallStep";

/**
 * State machine of the Export Wizard. `options` is what the Configure step shows; `applied` is what
 * previews and installs use. They differ only while the user decides what to do with hand edits
 * (AC-25): the workflow text is never replaced before that choice.
 */
export function useExportWizard(agentId: string) {
  const t = useTranslations("ci.exportWizard");
  const { data: repos = [] } = useRepos();
  const [step, setStep] = React.useState(0);
  const [repo, setRepo] = React.useState<string | null>(null);
  const [options, setOptions] = React.useState<WizardOptions>({ triggers: [...DEFAULT_TRIGGERS], postAs: "github_review" });
  const [applied, setApplied] = React.useState<WizardOptions>(options);
  const [workflowEdit, setWorkflowEdit] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  const [chosenMode, setMode] = React.useState<InstallMode | null>(null);
  const [replace, setReplace] = React.useState(false);
  const [reuseBranch, setReuseBranch] = React.useState(false);
  const [branchConflict, setBranchConflict] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<{ kind: "pr" | "zip"; url: string | null } | null>(null);

  const preflight = useCiPreflight(agentId, repo ? buildInput({ repo, base: "main", options: applied, workflowEdit: null, fingerprint: null }) : null);
  const base = preflight.data?.default_branch ?? "main";
  const preview = useCiPreview(
    agentId,
    repo && step >= 1 ? buildInput({ repo, base, options: applied, workflowEdit: null, fingerprint: null }) : null,
  );
  const exportPr = useCiExport(agentId);
  const exportZip = useCiExportZip(agentId);

  const generated = workflowOf(preview.data);
  const unsupported = preflight.data?.error_code === "provider_unsupported";
  const canPr = !unsupported && (preflight.data?.can_open_pr ?? false);
  const mode: InstallMode = chosenMode ?? (canPr ? "pr" : "zip");
  const other = preflight.data?.existing_installation;
  const needsReplace = !!other && other.agent_id !== agentId;
  const installing = exportPr.isPending || exportZip.isPending;

  const changeOptions = (next: WizardOptions) => {
    setOptions(next);
    if (next.triggers.length === 0) return;
    if (workflowEdit === null) setApplied(next);
    else setAsking(true);
  };

  const fail = (e: unknown) => {
    const code = errorCodeOf(e);
    if (code === "snapshot_stale") void preview.refetch();
    if (code === "branch_conflict") setBranchConflict(true);
    setError(code && t.has(`errorCodes.${code}`) ? t(`errorCodes.${code}`) : e instanceof Error ? e.message : t("errorTitle"));
  };

  const install = () => {
    if (!repo || !preview.data) return;
    setError(null);
    const input = buildInput({
      repo,
      base,
      options: applied,
      workflowEdit,
      fingerprint: preview.data.fingerprint,
      confirmReplace: replace,
      confirmBranchReuse: reuseBranch,
      action: mode === "pr" ? "open_pr" : "files",
    });
    if (mode === "pr") {
      exportPr.mutate(input, { onSuccess: (d) => setDone({ kind: "pr", url: d.pr_url }), onError: fail });
    } else {
      exportZip.mutate(input, {
        onSuccess: (blob) => {
          downloadBlob(blob, "devdigest-ci.zip");
          setDone({ kind: "zip", url: null });
        },
        onError: fail,
      });
    }
  };

  const lastStep = STEPS.length - 1;
  const canContinue =
    step === 0 ? !!repo : step === 1 ? !!preview.data : step === 2 ? options.triggers.length > 0 : false;
  const canInstall = !!preview.data && !unsupported && !installing && (!needsReplace || replace) && (mode !== "pr" || canPr);

  return {
    step, lastStep, repo, repos, options, preflight, preview, generated, unsupported, canPr, mode, needsReplace,
    replace, reuseBranch, branchConflict, error, done, asking, installing, canContinue, canInstall,
    workflowText: workflowEdit ?? generated,
    edited: workflowEdit !== null,
    next: () => setStep((s) => Math.min(lastStep, s + 1)),
    back: () => setStep((s) => Math.max(0, s - 1)),
    selectRepo: setRepo,
    setMode, setReplace, setReuseBranch,
    editWorkflow: (text: string) => setWorkflowEdit(text === generated ? null : text),
    toggle: (trigger: string) => changeOptions({ ...options, triggers: toggleTrigger(options.triggers, trigger, TRIGGER_TYPES) }),
    setPostAs: (postAs: CiPostAs) => changeOptions({ ...options, postAs }),
    regenerate: () => {
      setWorkflowEdit(null);
      setApplied(options);
      setAsking(false);
    },
    keepEdits: () => {
      setApplied(options);
      setAsking(false);
    },
    install,
  };
}
