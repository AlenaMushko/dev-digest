import type { OnboardingLlmOutput } from '../llm-schema.js';
import type { GroundedOutput, GroundingContext } from '../types.js';

/** Validates the model output against facts and candidate sets (AC-15..AC-19, AC-60, AC-64). Stub, T10. */
export function groundOutput(_output: OnboardingLlmOutput, _ctx: GroundingContext): GroundedOutput {
  throw new Error('NOT_IMPLEMENTED');
}
