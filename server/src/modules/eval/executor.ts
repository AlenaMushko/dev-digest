import PQueue from 'p-queue';
import type { EvalRunResult, LLMProvider } from '@devdigest/shared';
import { reviewPullRequest } from '@devdigest/reviewer-core';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { redactText } from '../_shared/redact.js';
import { RUN_CONCURRENCY } from './constants.js';
import { redactCase } from './domain/redact-case.js';
import { aggregateRun, scoreCase, type CaseScore } from './domain/scoring.js';
import type { SnapshotCase } from './domain/hashes.js';
import type { EvalRunStore, ExecutionRun, FinishRun, LlmPort } from './ports.js';

/** Snapshot executor (AC-18, AC-20, AC-21). Reads only the frozen run, never live cases. */

export interface TaskQueue {
  add<T>(fn: () => Promise<T>): Promise<T>;
  onIdle(): Promise<void>;
}

export interface ExecutorDeps {
  repo: EvalRunStore;
  llm: LlmPort;
  clock: () => Date;
  /** Defaults to a `p-queue` with the given concurrency. */
  newQueue?: (concurrency: number) => TaskQueue;
  /** One content-free line per case: ids, counts, cost only (never case text). */
  log?: (fields: Record<string, unknown>, msg: string) => void;
}

const MAX_ERROR_CHARS = 500;

/** Error text is untrusted (provider echoes): mask secrets, then truncate. */
function safeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactText(raw).text.slice(0, MAX_ERROR_CHARS);
}

const skillBlock = (s: { name: string; body: string }): string => `### ${s.name}\n${s.body}`;

interface CaseOutcome {
  result: EvalRunResult;
  score: CaseScore | null;
  kept: number;
  dropped: number;
}

async function runCase(run: ExecutionRun, c: SnapshotCase, llm: LLMProvider): Promise<CaseOutcome> {
  const t0 = performance.now();
  try {
    // AC-48b: redact again before anything reaches the model.
    const { value } = redactCase(c);
    const cfg = run.agentConfig;
    const outcome = await reviewPullRequest({
      systemPrompt: cfg.system_prompt,
      model: cfg.model,
      diff: parseUnifiedDiff(value.input_diff),
      llm,
      strategy: cfg.strategy,
      ...(cfg.skills.length > 0 ? { skills: cfg.skills.map(skillBlock) } : {}),
    });
    const findings = outcome.review.findings;
    const score = scoreCase(value.expected_output, findings, outcome.dropped.length);
    return {
      score,
      kept: findings.length,
      dropped: outcome.dropped.length,
      result: {
        case_id: c.id,
        name: c.name,
        status: score.pass ? 'pass' : 'fail',
        findings,
        dropped: outcome.dropped,
        tp: score.tp,
        fp: score.fp,
        fn: score.fn,
        invalid_citations: score.invalid_citations,
        expected: score.expected,
        got: score.got,
        pass: score.pass,
        duration_ms: Math.round(performance.now() - t0),
        tokens_in: outcome.tokensIn,
        tokens_out: outcome.tokensOut,
        cost_usd: outcome.costUsd,
        error: null,
      },
    };
  } catch (err) {
    return {
      score: null,
      kept: 0,
      dropped: 0,
      result: {
        case_id: c.id,
        name: c.name,
        status: 'error',
        findings: [],
        dropped: [],
        tp: 0,
        fp: 0,
        fn: 0,
        invalid_citations: 0,
        expected: 0,
        got: 0,
        pass: false,
        duration_ms: Math.round(performance.now() - t0),
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: null,
        error: safeError(err),
      },
    };
  }
}

const emptyFinish = (at: Date, startedAt: Date, error: string, errored: number): FinishRun => ({
  status: 'failed',
  error,
  recall: null,
  precision: null,
  grounding_pass_rate: null,
  invalid_citations: 0,
  tp: 0,
  fp: 0,
  fn: 0,
  cases_passed: 0,
  errored_cases: errored,
  cost_usd: null,
  tokens_in: 0,
  tokens_out: 0,
  duration_ms: Math.max(0, at.getTime() - startedAt.getTime()),
  finished_at: at,
});

export async function executeRun(deps: ExecutorDeps, runId: string): Promise<void> {
  const { repo, clock } = deps;
  const run = await repo.getRunForExecution(runId);
  if (!run) return;
  const startedAt = clock();
  if (!(await repo.markRunning(runId, startedAt))) return;

  try {
    const llm = await deps.llm.resolve(run.agentConfig);
    const queue = deps.newQueue?.(RUN_CONCURRENCY) ?? new PQueue({ concurrency: RUN_CONCURRENCY });
    const outcomes: CaseOutcome[] = [];
    // A persistence failure must never escape as an unhandled rejection of a queued task:
    // each task catches it, the first one is kept, remaining cases are skipped (no wasted LLM
    // cost), and the run is failed after the queue drains.
    let persistError: unknown = null;
    for (const c of run.casesSnapshot) {
      void queue.add(async () => {
        if (persistError !== null) return;
        try {
          const o = await runCase(run, c, llm);
          await repo.saveResult(runId, o.result);
          deps.log?.(
            { runId, caseId: c.id, pass: o.result.pass, tp: o.result.tp, fp: o.result.fp, fn: o.result.fn, cost: o.result.cost_usd },
            'eval case finished',
          );
          outcomes.push(o);
        } catch (err) {
          persistError ??= err;
        }
      });
    }
    await queue.onIdle();
    if (persistError !== null) throw persistError;

    const finishedAt = clock();
    const ok = outcomes.filter((o) => o.score !== null);
    const errored = outcomes.length - ok.length;
    if (ok.length === 0) {
      await repo.finishRun(runId, emptyFinish(finishedAt, startedAt, 'every case errored', errored));
      return;
    }
    const m = aggregateRun(
      ok.map((o) => o.score!),
      ok.map((o) => ({ kept: o.kept, dropped: o.dropped })),
    );
    const costs = outcomes.map((o) => o.result.cost_usd).filter((x): x is number => x !== null);
    await repo.finishRun(runId, {
      status: 'succeeded',
      error: null,
      recall: m.recall,
      precision: m.precision,
      grounding_pass_rate: m.grounding_pass_rate,
      invalid_citations: m.invalid_citations,
      tp: m.tp,
      fp: m.fp,
      fn: m.fn,
      cases_passed: m.cases_passed,
      errored_cases: errored,
      cost_usd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
      tokens_in: outcomes.reduce((n, o) => n + o.result.tokens_in, 0),
      tokens_out: outcomes.reduce((n, o) => n + o.result.tokens_out, 0),
      duration_ms: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      finished_at: finishedAt,
    });
  } catch (err) {
    await repo.finishRun(runId, emptyFinish(clock(), startedAt, safeError(err), 0));
  }
}

export type { LLMProvider };
