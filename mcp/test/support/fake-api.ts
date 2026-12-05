/** In-memory DevDigestApi for tests: seeded data + a call log (to assert "never POST", "once", …). */
import { ApiHttpError } from '../../src/api/errors.js';
import type {
  ActiveRun,
  Agent,
  CallOptions,
  Convention,
  ConventionsPage,
  DevDigestApi,
  Pull,
  Repo,
  Review,
  Run,
  StartReviewResult,
  ApiFinding,
  BlastRadius,
} from '../../src/api/types.js';

export interface FakeData {
  agents: Agent[];
  repos: Repo[];
  pulls: Record<string, Pull[]>; // by repo id
  runs: Record<string, Run[]>; // by pr id
  active: Record<string, ActiveRun[]>;
  reviews: Record<string, Review[]>;
  conventions: Record<string, ConventionsPage>;
  /** by `${repoId}#${prNumber}`; a missing key = the API's 404 for a PR not in the local DB. */
  blast: Record<string, BlastRadius>;
}

export class FakeApi implements DevDigestApi {
  calls: { method: string; args: unknown[] }[] = [];
  data: FakeData;
  /** Set to make every call throw this. */
  failWith: unknown = null;
  /** Make ONE method throw (others keep working). */
  failOn: Partial<Record<keyof DevDigestApi, unknown>> = {};
  /** How many times `failOn[method]` fires (default: every call). */
  failTimes: Partial<Record<keyof DevDigestApi, number>> = {};
  private runSeq = 0;
  /** Called after each call is logged (n = how many times that method was called so far). */
  onCall: ((method: string, n: number) => void) | null = null;
  /** startReview records the run, then rejects with this (a lost POST response). */
  loseStartResponse: unknown = null;
  private startGate: Promise<void> | null = null;

  constructor(data: Partial<FakeData> = {}) {
    this.data = { agents: [], repos: [], pulls: {}, runs: {}, active: {}, reviews: {}, conventions: {}, blast: {}, ...data };
  }

  private log(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
    this.onCall?.(method, this.count(method));
  }

  private rec<T>(method: keyof DevDigestApi, args: unknown[], value: () => T): Promise<T> {
    this.log(method, args);
    if (this.failWith) return Promise.reject(this.failWith);
    if (this.shouldFail(method)) return Promise.reject(this.failOn[method]);
    return Promise.resolve(value());
  }

  private shouldFail(method: keyof DevDigestApi): boolean {
    if (!this.failOn[method]) return false;
    const left = this.failTimes[method];
    if (left === undefined) return true;
    if (left <= 0) return false;
    this.failTimes[method] = left - 1;
    return true;
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  /** Hold startReview open (after it is logged) until `release()` — for concurrency / abort tests. */
  deferStart(): { release: () => void } {
    let release!: () => void;
    this.startGate = new Promise<void>((r) => (release = r));
    return { release };
  }

  /** Server-side effect of a started run: a `running` row, also listed as active. */
  recordRun(prId: string, agentId: string): Run {
    const name = this.data.agents.find((a) => a.id === agentId)?.name ?? agentId;
    const run: Run = {
      run_id: `run-${++this.runSeq}`,
      agent_id: agentId,
      agent_name: name,
      status: 'running',
      error: null,
      duration_ms: null,
      cost_usd: null,
      ran_at: new Date().toISOString(),
    };
    (this.data.runs[prId] ??= []).unshift(run);
    (this.data.active[prId] ??= []).unshift({ run_id: run.run_id, agent_id: agentId, agent_name: name, ran_at: run.ran_at });
    return run;
  }

  /** Move a run to a terminal state (and optionally attach its review). */
  finishRun(
    prId: string,
    runId: string,
    end: { status: 'done' | 'failed' | 'cancelled'; error?: string; review?: Review; duration_ms?: number; cost_usd?: number },
  ): void {
    const run = (this.data.runs[prId] ?? []).find((r) => r.run_id === runId);
    if (run) {
      run.status = end.status;
      run.error = end.error ?? null;
      run.duration_ms = end.duration_ms ?? 1000;
      run.cost_usd = end.cost_usd ?? 0.01;
    }
    this.data.active[prId] = (this.data.active[prId] ?? []).filter((r) => r.run_id !== runId);
    if (end.review) (this.data.reviews[prId] ??= []).push(end.review);
  }

  listAgents = (_o?: CallOptions) => this.rec('listAgents', [], () => this.data.agents);
  listRepos = (_o?: CallOptions) => this.rec('listRepos', [], () => this.data.repos);
  listPulls = (repoId: string, _o?: CallOptions) => this.rec('listPulls', [repoId], () => this.data.pulls[repoId] ?? []);
  listRuns = (prId: string, _o?: CallOptions) => this.rec('listRuns', [prId], () => this.data.runs[prId] ?? []);
  activeRuns = (prId: string, _o?: CallOptions) => this.rec('activeRuns', [prId], () => this.data.active[prId] ?? []);
  startReview = async (prId: string, agentId: string, _o?: CallOptions): Promise<StartReviewResult> => {
    this.log('startReview', [prId, agentId]);
    if (this.failWith) throw this.failWith;
    if (this.shouldFail('startReview')) throw this.failOn.startReview;
    if (this.startGate) await this.startGate;
    const run = this.recordRun(prId, agentId);
    if (this.loseStartResponse) throw this.loseStartResponse;
    return { runs: [{ run_id: run.run_id, agent_id: agentId, agent_name: run.agent_name ?? agentId }] };
  };
  cancelRun = (runId: string, _o?: CallOptions) => this.rec('cancelRun', [runId], () => undefined);
  listReviews = (prId: string, _o?: CallOptions) => this.rec('listReviews', [prId], () => this.data.reviews[prId] ?? []);
  getBlastRadius = (repoId: string, n: number, _o?: CallOptions) => {
    this.log('getBlastRadius', [repoId, n]);
    if (this.failWith) return Promise.reject(this.failWith);
    if (this.shouldFail('getBlastRadius')) return Promise.reject(this.failOn.getBlastRadius);
    const hit = this.data.blast[`${repoId}#${n}`];
    return hit ? Promise.resolve(hit) : Promise.reject(new ApiHttpError(404, 'not_found', 'PR not found', null));
  };
  listConventions = (repoId: string, _o?: CallOptions) =>
    this.rec('listConventions', [repoId], () => this.data.conventions[repoId] ?? { scan: null, candidates: [] as Convention[] });
}

// ---- builders ----
export const agent = (o: Partial<Agent> & { id: string; name: string }): Agent => ({ enabled: true, ...o });
export const repo = (id: string, full_name: string): Repo => ({ id, full_name });
export const pull = (id: string, number: number, head_sha: string | null = 'sha1'): Pull => ({ id, number, head_sha });

export function finding(o: Partial<ApiFinding> & { id: string }): ApiFinding {
  return {
    severity: 'WARNING',
    category: 'bug',
    title: `title ${o.id}`,
    file: 'src/a.ts',
    start_line: 1,
    end_line: 1,
    rationale: 'because',
    confidence: 0.8,
    ...o,
  };
}

export function review(o: Partial<Review> & { id: string }): Review {
  return {
    run_id: `run-of-${o.id}`,
    agent_id: 'ag1',
    agent_name: 'Security',
    kind: 'review',
    verdict: 'COMMENT',
    summary: 'ok',
    score: 80,
    head_sha: 'sha1',
    created_at: '2026-01-01T00:00:00.000Z',
    findings: [],
    ...o,
  };
}
