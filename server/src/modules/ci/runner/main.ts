import type { CiExecutionStatus, CiFailOn, CiPostAs, CiVerdict, Finding, GitHubClient, LLMProvider } from '@devdigest/shared';
import { gateTriggered } from '@devdigest/reviewer-core';
import { providerSecretName } from '../provider.js';
import { manifestPath } from '../service/snapshot.js';
import { buildArtifact, type ArtifactFacts } from './artifact.js';
import { loadConfig, peekFailOn, slugFromArgv, validAgentSlug, type LoadedConfig } from './config.js';
import { NATIVE_EVENT_UNAVAILABLE, RESULT_FILE } from './constants.js';
import { fetchRevisionBoundDiff } from './diff.js';
import { isFork, parseEvent, type PrEvent } from './event.js';
import { exitCodeFor } from './exit.js';
import { publish, type PublishResult } from './publish.js';
import { runReview } from './review.js';

/** Everything the runner touches outside its own logic, so tests inject fakes. */
export interface RunnerDeps {
  env: Record<string, string | undefined>;
  /** Reads a file under the base checkout; null when absent. */
  readFile: (path: string) => Promise<Uint8Array | null>;
  writeFile: (path: string, contents: string) => Promise<void>;
  github: GitHubClient;
  /**
   * LLM factory; the runner passes transport `maxRetries: 2` (AC-96) and the real
   * one builds `OpenRouterProvider` with it.
   */
  llm: (provider: string, apiKey: string, opts: { maxRetries: number }) => LLMProvider;
  now: () => Date;
  /** `['--agent', <slug>, '--post-as', <github_review|pr_comment|none>]`. */
  argv: string[];
  /** `process.versions.node`; injected so the AC-68 check is testable. */
  nodeVersion: string;
  /** R7 allowlist of 'native event unavailable' 422 messages; defaults to `NATIVE_EVENT_UNAVAILABLE`. Tests inject their own. */
  nativeEventUnavailable?: readonly string[];
  /** Every stdout / stderr line (AC-58 asserts no secret reaches either). */
  log: (stream: 'stdout' | 'stderr', line: string) => void;
}

const POST_AS = new Set<string>(['github_review', 'pr_comment', 'none']);
const NOT_POSTED: PublishResult = { publish_status: 'not_posted', publish_error: null, review_event: null, review_event_fallback: false };

interface Outcome {
  status: CiExecutionStatus;
  code: string | null;
  verdict: CiVerdict | null;
  findings: Finding[] | null;
  cost: number | null;
  publish: PublishResult;
}
const stop = (status: CiExecutionStatus, code: string): Outcome => ({
  status,
  code,
  verdict: null,
  findings: null,
  cost: null,
  publish: NOT_POSTED,
});

/** Runs one review and returns the process exit code (spec R5 / R8). */
export async function runRunner(deps: RunnerDeps): Promise<number> {
  const started = deps.now();
  const secrets = [deps.env.GITHUB_TOKEN];
  const mask = (s: string) =>
    secrets.reduce<string>((acc, v) => (v && v.length >= 4 ? acc.split(v).join('***') : acc), s);
  const log = (stream: 'stdout' | 'stderr', line: string) => deps.log(stream, mask(line));

  const slugArg = slugFromArgv(deps.argv, '--agent');
  const postArg = slugFromArgv(deps.argv, '--post-as') ?? 'github_review';
  const facts = {
    slug: slugArg ?? 'unknown',
    failOn: 'critical' as CiFailOn,
    event: null as PrEvent | null,
    config: null as LoadedConfig | null,
  };
  let outcome: Outcome;
  try {
    outcome = await execute();
  } catch (e) {
    log('stderr', `runner error: ${e instanceof Error ? e.message : String(e)}`);
    outcome = stop('failed', 'runner_error');
  }

  const runId = Number(deps.env.GITHUB_RUN_ID);
  const attempt = Number(deps.env.GITHUB_RUN_ATTEMPT);
  const ev = facts.event;
  const artifactFacts: ArtifactFacts = {
    execution_status: outcome.status,
    verdict: outcome.verdict,
    error_code: outcome.code,
    findings: outcome.findings,
    failOn: facts.failOn,
    cost_usd: outcome.cost,
    duration_ms: deps.now().getTime() - started.getTime(),
    publish: outcome.publish,
    repository: ev?.repository ?? deps.env.GITHUB_REPOSITORY ?? 'unknown/unknown',
    repository_id: ev?.repositoryId ?? 0,
    pr_number: ev?.prNumber ?? null,
    head_sha: ev?.headSha ?? null,
    base_sha: ev?.baseSha ?? null,
    workflow_run_id: Number.isInteger(runId) ? runId : 0,
    run_attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : 1,
    agent: facts.slug,
    provider: facts.config?.manifest.provider ?? null,
    model: facts.config?.manifest.model ?? null,
    config_fingerprint: facts.config?.fingerprint ?? null,
  };
  try {
    await deps.writeFile(RESULT_FILE, buildArtifact(artifactFacts, mask));
  } catch (e) {
    log('stderr', `could not write ${RESULT_FILE}: ${e instanceof Error ? e.message : String(e)}`);
  }
  log('stdout', `DevDigest: ${outcome.status}${outcome.code ? ` (${outcome.code})` : ''}${outcome.verdict ? ` verdict=${outcome.verdict}` : ''}`);
  return exitCodeFor({ status: outcome.status, verdict: outcome.verdict, failOn: facts.failOn });

  async function execute(): Promise<Outcome> {
    facts.event = parseEvent(deps.env.GITHUB_EVENT_PATH ? await deps.readFile(deps.env.GITHUB_EVENT_PATH) : null);
    const validSlug = validAgentSlug(slugArg);
    const manifestBytes = validSlug ? await deps.readFile(manifestPath(slugArg)) : null;
    facts.failOn = peekFailOn(manifestBytes);

    if (Number.parseInt(deps.nodeVersion.split('.')[0] ?? '0', 10) < 22) return stop('failed', 'node_unsupported');
    const event = facts.event;
    if (!event) return stop('failed', 'event_invalid');
    if (isFork(event)) return stop('skipped', 'fork_pr');
    if (!validSlug || !POST_AS.has(postArg)) return stop('failed', 'config_invalid');
    const config = await loadConfig(deps.readFile, slugArg, manifestBytes);
    if (!config) return stop('failed', 'config_invalid');
    facts.config = config;
    facts.failOn = config.manifest.ci_fail_on;

    const secretName = providerSecretName(config.manifest.provider);
    if (!secretName) return stop('failed', 'provider_unsupported');
    const apiKey = deps.env[secretName];
    if (!apiKey) return stop('failed', 'llm_secret_missing');
    secrets.push(apiKey);

    const [owner, name] = event.baseRepo.split('/') as [string, string];
    const repo = { owner, name };
    const diff = await fetchRevisionBoundDiff(deps.github, repo, event);
    if (!diff.ok) return stop('failed', diff.code);

    const llm = deps.llm(config.manifest.provider, apiKey, { maxRetries: 2 });
    const reviewed = await runReview({ llm, config, pr: diff.pr, diff: diff.diff });
    if (!reviewed.ok) return stop('failed', reviewed.code);

    const { review, costUsd } = { review: reviewed.outcome.review, costUsd: reviewed.outcome.costUsd };
    const verdict: CiVerdict = gateTriggered(review.findings, config.manifest.ci_fail_on) ? 'fail' : 'pass';
    const published = await publish({
      github: deps.github,
      repo,
      prNumber: event.prNumber,
      headSha: event.headSha,
      postAs: postArg as CiPostAs,
      failOn: config.manifest.ci_fail_on,
      review,
      diff: diff.diff,
      verdict,
      allowlist: deps.nativeEventUnavailable ?? NATIVE_EVENT_UNAVAILABLE,
      mask,
    });
    if (published.publish_error) log('stderr', `publish failed: ${published.publish_error}`);
    return { status: 'completed', code: null, verdict, findings: review.findings, cost: costUsd, publish: published };
  }
}
