import type { BriefGeneration, BriefStaleReason, PrRiskBrief } from '@devdigest/shared';
import type { BriefRow, Deadline, FingerprintInput } from '../types.js';

export function deriveLatestGeneration(_row: BriefRow): BriefGeneration | null {
  throw new Error('NOT_IMPLEMENTED');
}

export function staleReasons(_input: {
  brief: PrRiskBrief | null;
  prHeadSha: string;
  storedFingerprint: string | null;
  currentFingerprint: string | null;
}): BriefStaleReason[] {
  throw new Error('NOT_IMPLEMENTED');
}

export function canonicalFingerprint(_input: FingerprintInput): string {
  throw new Error('NOT_IMPLEMENTED');
}

/** The ONLY fingerprint entry point (D15): `sha256(canonicalFingerprint(input))`. */
export function computeBriefFingerprint(
  _input: FingerprintInput,
  _sha256: (text: string) => string,
): string {
  throw new Error('NOT_IMPLEMENTED');
}

export function createDeadline(_startMs: number, _budgetMs: number): Deadline {
  throw new Error('NOT_IMPLEMENTED');
}

export function classifyLlmError(
  _err: unknown,
): 'llm_schema' | 'llm_timeout' | 'llm_error' | 'no_llm_key' {
  throw new Error('NOT_IMPLEMENTED');
}
