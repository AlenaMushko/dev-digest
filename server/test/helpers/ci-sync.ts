import type { CiResultArtifact, WorkflowRunAttempt, WorkflowRunSummary, WorkflowRunsPage, RunArtifact } from '@devdigest/shared';
import { eq } from 'drizzle-orm';
import * as t from '../../src/db/schema.js';
import { artifactOf, zipOf, REPO, REPO_ID, HEAD_SHA, type FakeGhOptions } from './ci.js';
import { RESULT_FILE } from '../../src/modules/ci/runner/constants.js';
import type { CiWorld } from './ci-it.js';
import { get, post, ciApp } from './ci-it.js';

/** One workflow-run attempt as GitHub would report it, plus its artifact. */
export interface Attempt {
  runId: number;
  attempt: number;
  created?: string;
  status?: string;
  conclusion?: string;
  /** Artifact content: an object (valid result), raw bytes, 'none' (no artifact), 'expired'. */
  artifact?: Partial<CiResultArtifact> | Uint8Array | 'none' | 'expired';
  prNumber?: number;
}

export const artifactId = (a: Attempt) => a.runId * 10 + a.attempt;

/** Builds the scripted GitHub state for a set of attempts (runs list is newest first). */
export function ghFor(attempts: Attempt[], extra: Partial<FakeGhOptions> = {}): FakeGhOptions & { runPages: WorkflowRunsPage[] } {
  const byRun = new Map<number, Attempt[]>();
  for (const a of attempts) byRun.set(a.runId, [...(byRun.get(a.runId) ?? []), a]);
  const runs: WorkflowRunSummary[] = [...byRun.values()]
    .map((list) => {
      const latest = list.reduce((m, x) => (x.attempt > m.attempt ? x : m));
      return {
        id: latest.runId,
        created_at: latest.created ?? '2026-12-17T10:00:00Z',
        status: latest.status ?? 'completed',
        conclusion: latest.conclusion ?? 'success',
        html_url: `https://github.com/${REPO}/actions/runs/${latest.runId}`,
        head_sha: HEAD_SHA,
        run_attempt: latest.attempt,
        pr_number: latest.prNumber ?? 7,
      };
    })
    .sort((x, y) => y.created_at.localeCompare(x.created_at));
  const attemptsMap: Record<string, WorkflowRunAttempt> = {};
  const artifacts: Record<string, RunArtifact[]> = {};
  const downloads: Record<number, Uint8Array> = {};
  for (const a of attempts) {
    attemptsMap[`${a.runId}:${a.attempt}`] = {
      run_attempt: a.attempt,
      run_started_at: a.created ?? '2026-12-17T10:00:00Z',
      updated_at: a.created ?? '2026-12-17T10:00:00Z',
      status: a.status ?? 'completed',
      conclusion: a.conclusion ?? 'success',
      html_url: `https://github.com/${REPO}/actions/runs/${a.runId}/attempts/${a.attempt}`,
      head_sha: HEAD_SHA,
      pr_number: a.prNumber ?? 7,
    };
    const art = a.artifact;
    if (art === 'none') continue;
    const id = artifactId(a);
    const bytes =
      art instanceof Uint8Array
        ? art
        : zipOf({ [RESULT_FILE]: JSON.stringify(artifactOf({ workflow_run_id: a.runId, run_attempt: a.attempt, pr_number: a.prNumber ?? 7, ...(art && art !== 'expired' ? art : {}) })) });
    artifacts[`${a.runId}:${a.attempt}`] = [{ id, name: `devdigest-result-${a.attempt}`, size_in_bytes: bytes.length, expired: art === 'expired' }];
    if (art !== 'expired') downloads[id] = bytes;
  }
  const page: WorkflowRunsPage = { runs, has_more: false, rateLimit: null };
  return { runPages: [page], attempts: attemptsMap, artifacts, downloads, ...extra } as FakeGhOptions & { runPages: WorkflowRunsPage[] };
}

export async function syncUntilIdle(w: CiWorld, gh: import('./ci.js').FakeCiGitHub) {
  const app = await ciApp(w, gh);
  try {
    await post(app, '/ci/sync');
    for (let i = 0; i < 200; i++) {
      const s = await get(app, '/ci/sync');
      if (s.json.status !== 'in_progress') return s.json as { status: string; reset_at: string | null; error_code: string | null };
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('sync did not finish');
  } finally {
    await app.close();
  }
}

export async function ciRunRows(w: CiWorld) {
  return w.db.select({ ci: t.ciRuns, run: t.agentRuns }).from(t.ciRuns).innerJoin(t.agentRuns, eq(t.ciRuns.agentRunId, t.agentRuns.id));
}
export const REPO_FIXTURE = { REPO, REPO_ID };
