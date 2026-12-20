import type { CiInstallationStatus } from '@devdigest/shared';

/** Everything the R4 precedence rules look at. */
export interface StatusInput {
  current: CiInstallationStatus | null;
  replaced: boolean;
  remoteOperationFailed: boolean;
  /** Fingerprint of the exported paths on the base branch; null when none exist there. */
  baseFingerprint: string | null;
  exportedFingerprint: string | null;
  appliedFingerprint: string | null;
  /** Recomputed fingerprint of the agent's current export (same stored options). */
  currentFingerprint: string | null;
  openPr: boolean;
  zipOnly: boolean;
}

/**
 * R4 precedence, first match wins: replaced → error → drifted → outdated → active →
 * pending_pr → manual. An open PR or a ZIP alone is never `active`.
 */
export function evaluateInstallationStatus(i: StatusInput): CiInstallationStatus {
  if (i.replaced) return 'replaced';
  if (i.remoteOperationFailed) return 'error';
  const base = i.baseFingerprint;
  if (base !== null && base !== i.exportedFingerprint && base !== i.appliedFingerprint) return 'drifted';
  const updatePrOpen = i.openPr && i.currentFingerprint === i.exportedFingerprint;
  if (base !== null && base === i.appliedFingerprint && i.currentFingerprint !== i.appliedFingerprint && !updatePrOpen) {
    return 'outdated';
  }
  if (base !== null && base === i.exportedFingerprint) return 'active';
  if (i.openPr) return 'pending_pr';
  if (i.zipOnly) return 'manual';
  return i.current ?? 'pending_pr';
}
