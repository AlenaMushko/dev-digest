/** In-memory DevDigestApi for tests: seeded data + a call log (to assert "never POST", "once", …). */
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
} from '../../src/api/types.js';

export interface FakeData {
  agents: Agent[];
  repos: Repo[];
  pulls: Record<string, Pull[]>; // by repo id
  runs: Record<string, Run[]>; // by pr id
  active: Record<string, ActiveRun[]>;
  reviews: Record<string, Review[]>;
  conventions: Record<string, ConventionsPage>;
}

export class FakeApi implements DevDigestApi {
  calls: { method: string; args: unknown[] }[] = [];
  data: FakeData;
  /** Set to make every call throw this. */
  failWith: unknown = null;

  constructor(data: Partial<FakeData> = {}) {
    this.data = { agents: [], repos: [], pulls: {}, runs: {}, active: {}, reviews: {}, conventions: {}, ...data };
  }

  private rec<T>(method: string, args: unknown[], value: () => T): Promise<T> {
    this.calls.push({ method, args });
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve(value());
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  listAgents = (_o?: CallOptions) => this.rec('listAgents', [], () => this.data.agents);
  listRepos = (_o?: CallOptions) => this.rec('listRepos', [], () => this.data.repos);
  listPulls = (repoId: string, _o?: CallOptions) => this.rec('listPulls', [repoId], () => this.data.pulls[repoId] ?? []);
  listRuns = (prId: string, _o?: CallOptions) => this.rec('listRuns', [prId], () => this.data.runs[prId] ?? []);
  activeRuns = (prId: string, _o?: CallOptions) => this.rec('activeRuns', [prId], () => this.data.active[prId] ?? []);
  startReview = (prId: string, agentId: string, _o?: CallOptions): Promise<StartReviewResult> =>
    this.rec('startReview', [prId, agentId], () => ({ runs: [{ run_id: `run-${this.count('startReview')}`, agent_id: agentId, agent_name: agentId }] }));
  cancelRun = (runId: string, _o?: CallOptions) => this.rec('cancelRun', [runId], () => undefined);
  listReviews = (prId: string, _o?: CallOptions) => this.rec('listReviews', [prId], () => this.data.reviews[prId] ?? []);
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
