/* Export Wizard (AC-1..AC-32, AC-100, NFR-8): Target → Preview → Configure → Install, a focus-trapped
   dialog. Every file and count shown comes from the server preview; text from the repository or the
   API is rendered as text only. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { STEPS } from "./constants";
import { s } from "./styles";
import { useExportWizard } from "./useExportWizard";
import { ConfigureStep } from "./_components/ConfigureStep";
import { InstallStep } from "./_components/InstallStep";
import { PreviewStep } from "./_components/PreviewStep";
import { RegenerateDialog } from "./_components/RegenerateDialog";
import { Stepper } from "./_components/Stepper";
import { TargetStep } from "./_components/TargetStep";
import { WizardDialog } from "./_components/WizardDialog";

export interface ExportWizardProps {
  agentId: string;
  agentName: string;
  open: boolean;
  onClose: () => void;
}

export function ExportWizard({ agentId, agentName, open, onClose }: ExportWizardProps) {
  // Mounted only while open: closing discards every in-progress choice.
  return open ? <Wizard agentId={agentId} agentName={agentName} onClose={onClose} /> : null;
}

function Wizard({ agentId, agentName, onClose }: Omit<ExportWizardProps, "open">) {
  const t = useTranslations("ci.exportWizard");
  const w = useExportWizard(agentId);
  const names = Object.fromEntries(STEPS.map((k) => [k, t(`steps.${k}`)]));

  const footer = (
    <div style={s.foot}>
      {w.done ? (
        <Button kind="primary" onClick={onClose}>
          {t("close")}
        </Button>
      ) : (
        <>
          {w.step > 0 && (
            <Button kind="secondary" onClick={w.back}>
              {t("back")}
            </Button>
          )}
          {w.step < w.lastStep ? (
            <Button kind="primary" disabled={!w.canContinue} onClick={w.next}>
              {t("continue")}
            </Button>
          ) : (
            <Button kind="primary" disabled={!w.canInstall} loading={w.installing} onClick={w.install}>
              {w.installing ? t("installing") : t("install")}
            </Button>
          )}
        </>
      )}
    </div>
  );

  return (
    <WizardDialog title={t("title")} subtitle={t("subtitle", { agentName: agentName || t("thisAgent") })} closeLabel={t("closeLabel")} onClose={onClose} footer={footer}>
      <Stepper step={w.step} label={t("stepsLabel")} names={names} />
      <div style={s.body}>
        {w.step === 0 && <TargetStep repos={w.repos} repo={w.repo} onRepo={w.selectRepo} />}
        {w.step === 1 && (
          <PreviewStep
            preview={w.preview.data}
            loading={w.preview.isPending}
            failed={w.preview.isError}
            onRetry={() => void w.preview.refetch()}
            workflowText={w.workflowText}
            edited={w.edited}
            onEdit={w.editWorkflow}
          />
        )}
        {w.step === 2 && (
          <ConfigureStep triggers={w.options.triggers} onToggle={w.toggle} postAs={w.options.postAs} onPostAs={w.setPostAs} preflight={w.preflight.data} />
        )}
        {w.step === 3 && w.repo && (
          <InstallStep
            repo={w.repo}
            agentId={agentId}
            preflight={w.preflight.data}
            preview={w.preview.data}
            mode={w.mode}
            onMode={w.setMode}
            unsupported={w.unsupported}
            canPr={w.canPr}
            replace={w.replace}
            onReplace={w.setReplace}
            branchConflict={w.branchConflict}
            reuseBranch={w.reuseBranch}
            onReuseBranch={w.setReuseBranch}
            error={w.error}
            done={w.done}
          />
        )}
      </div>
      {w.asking && (
        <RegenerateDialog
          title={t("regenerateTitle")}
          body={t("regenerateBody")}
          regenerateLabel={t("regenerate")}
          keepLabel={t("keepEdits")}
          onRegenerate={w.regenerate}
          onKeep={w.keepEdits}
        />
      )}
    </WizardDialog>
  );
}
