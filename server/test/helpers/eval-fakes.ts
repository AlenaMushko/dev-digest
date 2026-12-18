import type {
  ChatMessage,
  CompletionResult,
  EvalCase,
  EvalRunResult,
  LLMProvider,
  StructuredRequest,
  StructuredResult,
} from '@devdigest/shared';
import type {
  EvalAgentReader,
  EvalAgentSource,
  EvalCaseStore,
  EvalFindingReader,
  EvalRunStore,
  ExecutionRun,
  FindingContext,
  FinishRun,
  NewCaseRow,
  NewRunRecord,
} from '../../src/modules/eval/ports.js';

/** In-memory fakes for the eval module's ports (hermetic unit tests, no DB / network). */

export const WS = 'ws-1';
export const AGENT = 'agent-1';

/** Drizzle wraps the driver error: the 23505 code sits on `cause` (server/INSIGHTS.md). */
export function uniqueViolation(): Error {
  return Object.assign(new Error('Failed query: insert'), { cause: { code: '23505' } });
}

export class FakeCaseStore implements EvalCaseStore {
  rows: (EvalCase & { workspaceId: string })[] = [];
  private seq = 0;

  seed(c: Partial<EvalCase> & { name: string }, ws = WS, agent = AGENT): EvalCase {
    const row = {
      id: `case-${++this.seq}`,
      owner_kind: 'agent' as const,
      owner_id: agent,
      input_diff: '',
      input_files: null,
      input_meta: null,
      expected_output: [],
      notes: null,
      source_finding_id: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
      workspaceId: ws,
      ...c,
    };
    this.rows.push(row);
    return row;
  }
  async listByAgent(ws: string, agentId: string) {
    return this.rows.filter((r) => r.workspaceId === ws && r.owner_id === agentId);
  }
  async get(ws: string, id: string) {
    return this.rows.find((r) => r.workspaceId === ws && r.id === id) ?? null;
  }
  async findBySourceFinding(ws: string, agentId: string, findingId: string) {
    return (
      this.rows.find((r) => r.workspaceId === ws && r.owner_id === agentId && r.source_finding_id === findingId) ??
      null
    );
  }
  async insert(ws: string, agentId: string, row: NewCaseRow) {
    if (this.rows.some((r) => r.workspaceId === ws && r.owner_id === agentId && r.name === row.name)) {
      throw uniqueViolation();
    }
    return this.seed({ ...row }, ws, agentId);
  }
  async update(ws: string, id: string, row: NewCaseRow) {
    const cur = this.rows.find((r) => r.workspaceId === ws && r.id === id);
    if (!cur) return null;
    if (this.rows.some((r) => r !== cur && r.workspaceId === ws && r.owner_id === cur.owner_id && r.name === row.name)) {
      throw uniqueViolation();
    }
    Object.assign(cur, row);
    return cur;
  }
  async remove(ws: string, id: string) {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.workspaceId === ws && r.id === id));
    return this.rows.length < n;
  }
}

export interface FakeRunRow {
  id: string;
  rec: NewRunRecord;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  startedAt: Date | null;
  results: EvalRunResult[];
  finish: FinishRun | null;
  error: string | null;
}

export class FakeRunStore implements EvalRunStore {
  runs: FakeRunRow[] = [];
  private seq = 0;
  /** Set to make `insertRun` raise a unique violation regardless of state (AC-19 unit). */
  forceConflict = false;

  async insertRun(rec: NewRunRecord) {
    const active = this.runs.some(
      (r) => r.rec.agentId === rec.agentId && (r.status === 'queued' || r.status === 'running'),
    );
    if (this.forceConflict || active) throw uniqueViolation();
    const row: FakeRunRow = {
      id: `run-${++this.seq}`,
      rec: structuredClone(rec),
      status: 'queued',
      startedAt: null,
      results: [],
      finish: null,
      error: null,
    };
    this.runs.push(row);
    return { id: row.id, status: 'queued' as const };
  }
  async findActiveRun(ws: string, agentId: string) {
    const r = this.runs.find(
      (x) => x.rec.workspaceId === ws && x.rec.agentId === agentId && (x.status === 'queued' || x.status === 'running'),
    );
    return r ? { id: r.id } : null;
  }
  async getRunForExecution(runId: string): Promise<ExecutionRun | null> {
    const r = this.runs.find((x) => x.id === runId);
    if (!r) return null;
    return {
      id: r.id,
      workspaceId: r.rec.workspaceId,
      agentId: r.rec.agentId,
      scope: r.rec.scope,
      agentConfig: structuredClone(r.rec.agentConfig),
      casesSnapshot: structuredClone(r.rec.casesSnapshot),
    };
  }
  async markRunning(runId: string, at: Date) {
    const r = this.runs.find((x) => x.id === runId);
    if (!r || r.status !== 'queued') return false;
    r.status = 'running';
    r.startedAt = at;
    return true;
  }
  async saveResult(runId: string, result: EvalRunResult) {
    this.runs.find((x) => x.id === runId)!.results.push(structuredClone(result));
  }
  async finishRun(runId: string, f: FinishRun) {
    const r = this.runs.find((x) => x.id === runId)!;
    r.status = f.status;
    r.finish = f;
    r.error = f.error;
  }
  async reapInterrupted() {
    let n = 0;
    for (const r of this.runs) {
      if (r.status === 'queued' || r.status === 'running') {
        r.status = 'failed';
        r.error = 'interrupted';
        n++;
      }
    }
    return n;
  }
  get(id: string): FakeRunRow {
    return this.runs.find((r) => r.id === id)!;
  }
}

export function makeAgent(over: Partial<EvalAgentSource> = {}): EvalAgentSource {
  return {
    id: AGENT,
    name: 'Security Reviewer',
    version: 3,
    provider: 'openai',
    model: 'gpt-4.1',
    system_prompt: 'You are a security-focused PR reviewer.',
    output_schema: null,
    strategy: 'single-pass',
    ...over,
  };
}

export class FakeAgentReader implements EvalAgentReader {
  agent: EvalAgentSource | null = makeAgent();
  skills: { name: string; version: number; body: string }[] = [];
  async getAgent(ws: string, agentId: string) {
    return ws === WS && this.agent && this.agent.id === agentId ? this.agent : null;
  }
  async loadPromptSkills() {
    return this.skills;
  }
}

export class FakeFindingReader implements EvalFindingReader {
  items = new Map<string, FindingContext>();
  async getFindingContext(ws: string, findingId: string) {
    return ws === WS ? (this.items.get(findingId) ?? null) : null;
  }
}

/** A diff for `src/config.ts`: new-side lines 10-13, line 12 added. GitHub-style patch (no file headers). */
export const CONFIG_PATCH = [
  '@@ -10,3 +10,4 @@',
  ' export const config = {',
  '   port: 3000,',
  '+  stripeKey: process.env.STRIPE_KEY,',
  ' };',
].join('\n');

export function findingContext(over: Partial<FindingContext> = {}): FindingContext {
  return {
    finding: {
      id: 'f1',
      title: 'Hardcoded Stripe secret key',
      file: 'src/config.ts',
      start_line: 12,
      end_line: 12,
      severity: 'CRITICAL',
      category: 'security',
      accepted_at: '2026-12-01T10:00:00.000Z',
      dismissed_at: null,
    },
    review: { agent_id: AGENT, head_sha: 'sha-1' },
    patch: CONFIG_PATCH,
    pr: { title: 'Add billing config', body: 'Wires Stripe.', files_head_sha: 'sha-1' },
    ...over,
  };
}

/** Review the scripted model returns; grounding runs on it for real. */
export interface ReviewFixture {
  findings?: {
    file: string;
    start_line: number;
    end_line?: number;
    severity?: 'CRITICAL' | 'WARNING' | 'SUGGESTION';
    category?: 'bug' | 'security' | 'perf' | 'style' | 'test';
    title?: string;
  }[];
  costUsd?: number | null;
}

export interface LlmCall {
  system: string;
  user: string;
}

/**
 * Scripted LLMProvider: `handler` sees the system prompt and the user text of each
 * call and returns the findings (or throws). Tracks peak concurrency.
 */
export class ScriptedLLM implements LLMProvider {
  readonly id = 'openai' as const;
  calls: LlmCall[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(
    private handler: (c: LlmCall) => ReviewFixture | Promise<ReviewFixture>,
    private opts: { delayMs?: number } = {},
  ) {}

  async listModels() {
    return [];
  }
  async complete(): Promise<CompletionResult> {
    throw new Error('complete() is not used by the review engine');
  }
  async embed(): Promise<number[][]> {
    return [];
  }
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const text = (role: ChatMessage['role']) =>
      req.messages
        .filter((m) => m.role === role)
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
    const call = { system: text('system'), user: text('user') };
    this.calls.push(call);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.opts.delayMs) await new Promise((r) => setTimeout(r, this.opts.delayMs));
      const fx = await this.handler(call);
      const findings = (fx.findings ?? []).map((f, i) => ({
        id: `f${i}`,
        severity: f.severity ?? 'WARNING',
        category: f.category ?? 'security',
        title: f.title ?? 'finding',
        file: f.file,
        start_line: f.start_line,
        end_line: f.end_line ?? f.start_line,
        rationale: 'why',
        confidence: 0.9,
        kind: 'finding',
      }));
      const data = (req.schema as { parse(v: unknown): T }).parse({
        verdict: findings.length ? 'request_changes' : 'approve',
        summary: 's',
        score: findings.length ? 50 : 95,
        findings,
      });
      return {
        data,
        model: req.model,
        tokensIn: 100,
        tokensOut: 50,
        costUsd: fx.costUsd === undefined ? 0.01 : fx.costUsd,
        raw: '{}',
        attempts: 1,
      };
    } finally {
      this.inFlight--;
    }
  }
}
