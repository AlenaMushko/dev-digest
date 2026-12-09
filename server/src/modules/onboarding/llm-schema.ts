import { z } from 'zod';
import { OnboardingStatementType, OnboardingTaskKind } from '@devdigest/shared';

/**
 * LLM output schema (AC-14, D3): arrays of `{id, text}` and nullable fields
 * only (strict structured outputs cannot represent records or optional keys).
 * The model supplies no paths, commands, diagram source or ids of its own.
 */
const IdText = (max: number) => z.object({ id: z.string(), text: z.string().max(max) });
const Evidence = z.array(z.string()).min(1).max(5);

export const OnboardingLlmOutput = z.object({
  statements: z
    .array(z.object({ type: OnboardingStatementType, text: z.string().max(200), evidence: Evidence }))
    .max(12),
  critical_explanations: z.array(IdText(120)),
  reading_explanations: z.array(IdText(120)),
  step_comments: z.array(IdText(80)),
  tasks: z
    .array(
      z.object({
        title: z.string().max(80),
        description: z.string().max(240),
        kind: OnboardingTaskKind,
        evidence: Evidence,
      }),
    )
    .max(5),
  diagram_labels: z.array(z.object({ index: z.number().int().min(0).max(11), label: z.string().max(60) })),
});
export type OnboardingLlmOutput = z.infer<typeof OnboardingLlmOutput>;

export const ONBOARDING_SCHEMA_NAME = 'onboarding_tour';
