"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, Modal } from "@devdigest/ui";
import { useEvalCaseDraft } from "@/lib/hooks/eval";
import { EvalCaseModal } from "./EvalCaseModal";

/** "Turn into eval case": fetches the unsaved draft of a finding, then opens the case modal (AC-9). */
export function EvalCaseFromFinding({ agentId, findingId, onClose }: { agentId: string; findingId: string; onClose: () => void }) {
  const t = useTranslations("eval");
  const router = useRouter();
  const draft = useEvalCaseDraft(findingId, true);

  if (draft.data) {
    return (
      <EvalCaseModal
        agentId={agentId}
        draft={draft.data}
        findingId={findingId}
        onClose={onClose}
        onOpenExisting={() => {
          onClose();
          router.push(`/agents/${agentId}?tab=evals`);
        }}
      />
    );
  }
  return (
    <Modal
      width={480}
      title={t("caseModal.titleNew")}
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <Button kind="secondary" onClick={onClose}>
            {t("caseModal.close")}
          </Button>
        </div>
      }
    >
      <div style={{ padding: 24 }} role={draft.isError ? "alert" : "status"}>
        {draft.isError ? t("caseModal.draftError", { message: draft.error?.message ?? "" }) : t("caseModal.draftLoading")}
      </div>
    </Modal>
  );
}
