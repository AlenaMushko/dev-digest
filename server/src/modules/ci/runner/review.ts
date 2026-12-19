import { reviewPullRequest, type ReviewOutcome } from '@devdigest/reviewer-core';
import { StructuredOutputError } from '@devdigest/reviewer-core/llm/openrouter.js';
import type { LLMProvider, PrDetail, UnifiedDiff } from '@devdigest/shared';
import type { LoadedConfig } from './config.js';

export type ReviewResult =
  | { ok: true; outcome: ReviewOutcome }
  | { ok: false; code: 'llm_error' | 'llm_output_invalid' };

/**
 * R5 step 6: one engine call, single-pass regardless of the manifest strategy, structured-output
 * retry budget 2 (≤ 3 attempts, each ≤ 3 transport tries → ≤ 9 requests, AC-96). The PR title and
 * body are the engine's untrusted `prDescription`; the system prompt is the base-commit manifest.
 */
export async function runReview(input: {
  llm: LLMProvider;
  config: LoadedConfig;
  pr: PrDetail;
  diff: UnifiedDiff;
}): Promise<ReviewResult> {
  const { config, pr } = input;
  try {
    const outcome = await reviewPullRequest({
      systemPrompt: config.manifest.system_prompt,
      model: config.manifest.model,
      diff: input.diff,
      llm: input.llm,
      strategy: 'single-pass',
      skills: config.skills.map((s) => s.body),
      memory: config.memory,
      prDescription: `Title: ${pr.title}\n\n${pr.body ?? ''}`,
      task: `Review pull request #${pr.number}.`,
      maxRetries: 2,
    });
    return { ok: true, outcome };
  } catch (e) {
    return { ok: false, code: e instanceof StructuredOutputError ? 'llm_output_invalid' : 'llm_error' };
  }
}
