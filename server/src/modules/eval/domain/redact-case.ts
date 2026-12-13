import type { EvalInputFile, EvalInputMeta, Expectation } from '@devdigest/shared';
import type { RedactionCounts } from '../../_shared/redact.js';

/** In-place secret masking over every text of a case (AC-48). Stub: implemented in T4. */

export interface RedactableCase {
  input_diff: string;
  input_files: EvalInputFile[] | null;
  input_meta: EvalInputMeta | null;
  expected_output?: Expectation[];
}

export function redactCase<T extends RedactableCase>(_c: T): { value: T; redactions: RedactionCounts } {
  throw new Error('NOT_IMPLEMENTED');
}
