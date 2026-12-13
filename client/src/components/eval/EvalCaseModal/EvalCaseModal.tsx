"use client";

import type { EvalCase, EvalCaseDraft } from "@devdigest/shared";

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

/** Stub — implemented in T11. */
export function EvalCaseModal(_props: EvalCaseModalProps): React.ReactElement | null {
  return null;
}
