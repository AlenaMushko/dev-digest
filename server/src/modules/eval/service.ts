import type {
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseListItem,
  EvalCaseSaved,
  EvalCompare,
  EvalDashboard,
  EvalRunDetail,
  EvalRunStartResponse,
  EvalRunSummary,
} from '@devdigest/shared';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { MAX_CASES_PER_AGENT, RUN_HISTORY_DEFAULT_LIMIT, RUN_HISTORY_MAX_LIMIT } from './constants.js';
import { validateCase } from './domain/case-validation.js';
import {
  DifferentAgentsError,
  buildCompare,
  buildDashboard,
  buildDraft,
  toRunSummary,
} from './domain/builders.js';
import { freezeRun } from './domain/hashes.js';
import { redactCase } from './domain/redact-case.js';
import { isUniqueViolation } from './helpers.js';
import type {
  EvalAgentReader,
  EvalCaseListing,
  EvalCaseStore,
  EvalFindingReader,
  EvalReadModel,
  EvalRunStore,
  NewCaseRow,
  RunExecutor,
} from './ports.js';

/** Case, draft and run-start use cases (AC-3, AC-9 … AC-19). Run methods: T7. */

export interface EvalServiceDeps {
  cases: EvalCaseStore;
  /** Cases with their latest result; absent in unit tests that only exercise CRUD. */
  caseListing?: EvalCaseListing;
  runs: EvalRunStore;
  agents: EvalAgentReader;
  findings: EvalFindingReader;
  /** History / compare / dashboard reads; absent in unit tests of the write path. */
  reads?: EvalReadModel;
  /** Started with `void` after the 202; never awaited by `startRun`. */
  executor: RunExecutor;
  clock: () => Date;
}

export class EvalService {
  constructor(protected readonly deps: EvalServiceDeps) {}

  /** Redact, parse, validate (AC-48, AC-4…AC-6, AC-47); throws the mapped HTTP error. */
  private prepare(input: EvalCaseInput): { row: NewCaseRow; redactions: Record<string, number> } {
    const { value, redactions } = redactCase(input);
    const checked = validateCase(value, parseUnifiedDiff(value.input_diff));
    if (!checked.ok) {
      if (checked.code === 'too_large') throw new AppError('too_large', 'Case exceeds a size limit', 413);
      const { code, ...details } = checked;
      throw new AppError(checked.code, `Invalid case: ${checked.code}`, 422, details);
    }
    const c = checked.value;
    return {
      redactions,
      row: {
        name: c.name,
        input_diff: c.input_diff,
        input_files: c.input_files ?? null,
        input_meta: c.input_meta ?? null,
        expected_output: c.expected_output,
        notes: c.notes ?? null,
        source_finding_id: c.source_finding_id ?? null,
      },
    };
  }

  private async requireAgent(ws: string, agentId: string) {
    const agent = await this.deps.agents.getAgent(ws, agentId);
    if (!agent) throw new NotFoundError('Agent not found');
    return agent;
  }

  async createCase(ws: string, agentId: string, input: EvalCaseInput): Promise<EvalCaseSaved> {
    await this.requireAgent(ws, agentId);
    if ((await this.deps.cases.listByAgent(ws, agentId)).length >= MAX_CASES_PER_AGENT) {
      throw new AppError('case_limit_reached', `At most ${MAX_CASES_PER_AGENT} cases per agent`, 422);
    }
    await this.assertSourceFinding(ws, input.source_finding_id);
    await this.assertStaleConfirmed(ws, input);
    const { row, redactions } = this.prepare(input);
    try {
      return { case: await this.deps.cases.insert(ws, agentId, row), redactions };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('case_name_taken', 'A case with this name exists', 409);
      throw err;
    }
  }

  /**
   * The source finding must exist in the caller's workspace: an unknown or foreign id is a
   * 404 (never an FK-violation 500, never a cross-workspace link). Context lookup is workspace-scoped.
   */
  private async assertSourceFinding(ws: string, findingId: string | null | undefined): Promise<void> {
    if (!findingId) return;
    if (!(await this.deps.findings.getFindingContext(ws, findingId))) throw new NotFoundError('Finding not found');
  }

  /** AC-15: staleness is recomputed from the source finding, never trusted from the client. */
  private async assertStaleConfirmed(ws: string, input: EvalCaseInput): Promise<void> {
    if (!input.source_finding_id || input.confirm_stale === true) return;
    const ctx = await this.deps.findings.getFindingContext(ws, input.source_finding_id);
    if (ctx && ctx.review.head_sha !== ctx.pr.files_head_sha) {
      throw new AppError('stale_diff_unconfirmed', 'The diff may not match the finding; confirm to save', 409);
    }
  }

  async updateCase(ws: string, caseId: string, input: EvalCaseInput): Promise<EvalCaseSaved> {
    const existing = await this.deps.cases.get(ws, caseId);
    if (!existing) throw new NotFoundError('Eval case not found');
    // An unchanged link (kept from the row) was validated at creation; a new one is validated now.
    if (input.source_finding_id && input.source_finding_id !== existing.source_finding_id) {
      await this.assertSourceFinding(ws, input.source_finding_id);
    }
    const { row, redactions } = this.prepare({
      ...input,
      source_finding_id: input.source_finding_id ?? existing.source_finding_id,
    });
    try {
      const updated = await this.deps.cases.update(ws, caseId, row);
      if (!updated) throw new NotFoundError('Eval case not found');
      return { case: updated, redactions };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('case_name_taken', 'A case with this name exists', 409);
      throw err;
    }
  }

  async deleteCase(ws: string, caseId: string): Promise<void> {
    if (!(await this.deps.cases.remove(ws, caseId))) throw new NotFoundError('Eval case not found');
  }

  async listCases(ws: string, agentId: string): Promise<EvalCase[]> {
    await this.requireAgent(ws, agentId);
    return this.deps.cases.listByAgent(ws, agentId);
  }

  async listCaseItems(ws: string, agentId: string): Promise<EvalCaseListItem[]> {
    await this.requireAgent(ws, agentId);
    if (this.deps.caseListing) return this.deps.caseListing.listWithLastResult(ws, agentId);
    return (await this.deps.cases.listByAgent(ws, agentId)).map((c) => ({ ...c, last_result: null }));
  }

  async draftFromFinding(ws: string, findingId: string): Promise<EvalCaseDraft> {
    const ctx = await this.deps.findings.getFindingContext(ws, findingId);
    if (!ctx) throw new NotFoundError('Finding not found');
    const agentId = ctx.review.agent_id;
    if (!agentId || !(await this.deps.agents.getAgent(ws, agentId))) {
      throw new AppError('no_agent', 'The finding has no agent to own an eval case', 422);
    }
    if (ctx.patch === null) throw new AppError('no_patch', 'The file has no patch; create the case manually', 422);
    const existing = await this.deps.cases.findBySourceFinding(ws, agentId, findingId);
    const taken = new Set((await this.deps.cases.listByAgent(ws, agentId)).map((c) => c.name));
    return buildDraft({
      finding: ctx.finding,
      review: ctx.review,
      patch: ctx.patch,
      pr: ctx.pr,
      takenNames: taken,
      existingCaseId: existing?.id ?? null,
    });
  }

  async startRun(ws: string, agentId: string, body: { case_id?: string }): Promise<EvalRunStartResponse> {
    const agent = await this.requireAgent(ws, agentId);

    let cases: EvalCase[];
    if (body.case_id) {
      const one = await this.deps.cases.get(ws, body.case_id);
      if (!one || one.owner_id !== agentId) throw new NotFoundError('Eval case not found');
      cases = [one];
    } else {
      cases = await this.deps.cases.listByAgent(ws, agentId);
    }
    if (cases.length === 0) throw new AppError('no_eval_cases', 'The agent has no eval cases', 422);

    const skillBlocks = await this.deps.agents.loadPromptSkills(agentId);
    const frozen = freezeRun({
      cases: cases.map((c) => ({
        id: c.id,
        name: c.name,
        input_diff: c.input_diff,
        input_files: c.input_files,
        input_meta: c.input_meta,
        expected_output: c.expected_output,
      })),
      agent,
      skillBlocks,
    });

    let created: { id: string; status: 'queued' };
    try {
      // The partial unique index decides a concurrent start; no read-then-insert (AC-19).
      created = await this.deps.runs.insertRun({
        workspaceId: ws,
        agentId,
        scope: body.case_id ? 'case' : 'all',
        provider: frozen.agent_config.provider,
        model: frozen.agent_config.model,
        agentVersion: frozen.agent_version,
        datasetHash: frozen.dataset_hash,
        configHash: frozen.config_hash,
        agentConfig: frozen.agent_config,
        casesSnapshot: frozen.cases_snapshot,
        casesTotal: frozen.cases_snapshot.length,
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const active = await this.deps.runs.findActiveRun(ws, agentId);
      throw new AppError('run_in_progress', 'A run is already active for this agent', 409, {
        run_id: active?.id ?? null,
      });
    }

    void this.deps.executor.run(created.id);
    return { run_id: created.id, status: 'queued' };
  }

  private get reads(): EvalReadModel {
    if (!this.deps.reads) throw new Error('read model not configured');
    return this.deps.reads;
  }

  async getRun(ws: string, runId: string): Promise<EvalRunDetail> {
    const run = await this.reads.getRunDetail(ws, runId);
    if (!run) throw new NotFoundError('Eval run not found');
    const { dataset_hash: _d, config_hash: _c, ...detail } = run;
    return detail;
  }

  async listRuns(
    ws: string,
    agentId: string,
    opts: { limit?: number; days?: number },
  ): Promise<EvalRunSummary[]> {
    await this.requireAgent(ws, agentId);
    const limit = Math.min(opts.limit ?? RUN_HISTORY_DEFAULT_LIMIT, RUN_HISTORY_MAX_LIMIT);
    const runs = await this.reads.listRuns(ws, agentId, { limit, ...(opts.days ? { days: opts.days } : {}) });
    return runs.map(toRunSummary);
  }

  async compare(ws: string, aId: string, bId: string): Promise<EvalCompare> {
    const [a, b] = await Promise.all([this.reads.getRunDetail(ws, aId), this.reads.getRunDetail(ws, bId)]);
    if (!a || !b) throw new NotFoundError('Eval run not found');
    try {
      return buildCompare(a, b);
    } catch (err) {
      if (err instanceof DifferentAgentsError) throw new AppError(err.code, err.message, err.statusCode);
      throw err;
    }
  }

  async dashboard(ws: string, opts: { agentId?: string; days?: number }): Promise<EvalDashboard> {
    const runOpts = { limit: RUN_HISTORY_MAX_LIMIT, ...(opts.days ? { days: opts.days } : {}) };
    const agents = await this.reads.listAgents(ws);
    const counts = await this.reads.caseCounts(ws, agents.map((a) => a.id));

    if (opts.agentId) {
      const agent = agents.find((a) => a.id === opts.agentId);
      if (!agent) throw new NotFoundError('Agent not found');
      const runs = await this.reads.listRuns(ws, agent.id, runOpts);
      return buildDashboard(runs, { id: agent.id, name: agent.name, cases_total: counts.get(agent.id) ?? 0 });
    }

    const perAgent = await Promise.all(
      agents.map(async (a) => ({
        agent: a,
        runs: await this.reads.listRuns(ws, a.id, runOpts),
      })),
    );
    const rows = perAgent.map(({ agent, runs }) => {
      const d = buildDashboard(runs, { id: agent.id, name: agent.name, cases_total: counts.get(agent.id) ?? 0 });
      return {
        agent_id: agent.id,
        agent_name: agent.name,
        model: agent.model,
        cases_total: d.cases_total,
        last_run: d.current,
        delta: d.delta,
        delta_reason: d.delta_reason,
        trend: d.trend,
      };
    });
    const recent = perAgent
      .flatMap(({ agent, runs }) => runs.map((r) => ({ ...toRunSummary(r), agent_name: agent.name })))
      .sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0))
      .slice(0, RUN_HISTORY_DEFAULT_LIMIT);
    return { kind: 'all', agents: rows, recent_runs: recent };
  }

  async reapInterrupted(): Promise<number> {
    return this.deps.runs.reapInterrupted(this.deps.clock());
  }
}
