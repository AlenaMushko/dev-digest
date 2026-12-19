import {
  CiResultArtifact,
  type CiExecutionStatus,
  type CiVerdict,
  type Finding,
} from '@devdigest/shared';
import { countBlockers } from '@devdigest/reviewer-core';
import type { CiFailOn } from '@devdigest/shared';
import type { PublishResult } from './publish.js';
import { MAX_ARTIFACT_JSON_BYTES, RUNNER_VERSION } from './constants.js';

export interface ArtifactFacts {
  execution_status: CiExecutionStatus;
  verdict: CiVerdict | null;
  error_code: string | null;
  findings: Finding[] | null;
  failOn: CiFailOn;
  cost_usd: number | null;
  duration_ms: number;
  publish: PublishResult;
  repository: string;
  repository_id: number;
  pr_number: number | null;
  head_sha: string | null;
  base_sha: string | null;
  workflow_run_id: number;
  run_attempt: number;
  agent: string;
  provider: string | null;
  model: string | null;
  config_fingerprint: string | null;
}

const count = (fs: Finding[], sev: Finding['severity']) => fs.filter((f) => f.severity === sev).length;

/** R6: builds the result, validates it against `CiResultArtifact` and bounds it to 64 KiB. */
export function buildArtifact(f: ArtifactFacts, mask: (s: string) => string): string {
  const fs = f.findings;
  const candidate = {
    schema_version: 1 as const,
    execution_status: f.execution_status,
    verdict: f.verdict,
    error_code: f.error_code,
    findings_count: fs ? fs.length : null,
    critical: fs ? count(fs, 'CRITICAL') : null,
    warning: fs ? count(fs, 'WARNING') : null,
    suggestion: fs ? count(fs, 'SUGGESTION') : null,
    blockers: fs ? countBlockers(fs, f.failOn) : null,
    cost_usd: f.cost_usd,
    duration_ms: Math.max(0, Math.round(f.duration_ms)),
    review_event: f.publish.review_event,
    review_event_fallback: f.publish.review_event_fallback,
    publish_status: f.publish.publish_status,
    publish_error: f.publish.publish_error ? mask(f.publish.publish_error).slice(0, 1000) : null,
    repository: f.repository,
    repository_id: f.repository_id,
    pr_number: f.pr_number,
    head_sha: f.head_sha,
    base_sha: f.base_sha,
    workflow_run_id: f.workflow_run_id,
    run_attempt: f.run_attempt,
    agent: f.agent,
    provider: f.provider,
    model: f.model,
    config_fingerprint: f.config_fingerprint,
    runner_version: RUNNER_VERSION,
  };
  const checked = CiResultArtifact.parse(candidate);
  const json = mask(JSON.stringify(checked));
  if (new TextEncoder().encode(json).byteLength > MAX_ARTIFACT_JSON_BYTES) {
    throw new Error('result artifact exceeds 64 KiB');
  }
  return json;
}
