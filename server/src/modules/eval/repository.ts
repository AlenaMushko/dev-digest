import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  Finding,
  type EvalCase,
  type EvalCaseListItem,
  type EvalInputFile,
  type EvalInputMeta,
  type EvalRunResult,
  type Expectation,
  type FindingCategory,
  type Severity,
} from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import type { RunDetailRecord, RunSummaryRecord } from './domain/builders.js';
import type {
  EvalCaseListing,
  EvalCaseStore,
  EvalFindingReader,
  EvalReadModel,
  EvalRunStore,
  ExecutionRun,
  FinishRun,
  FindingContext,
  NewCaseRow,
  NewRunRecord,
} from './ports.js';
import type { SnapshotCase } from './domain/hashes.js';

/** Drizzle adapter of every eval port. Every query carries `workspace_id` (AC-3, AC-31). */

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function toCase(r: typeof t.evalCases.$inferSelect): EvalCase {
  return {
    id: r.id,
    owner_kind: r.ownerKind,
    owner_id: r.ownerId,
    name: r.name,
    input_diff: r.inputDiff ?? '',
    input_files: (r.inputFiles as EvalInputFile[] | null) ?? null,
    input_meta: (r.inputMeta as EvalInputMeta | null) ?? null,
    expected_output: (r.expectedOutput as Expectation[] | null) ?? [],
    notes: r.notes,
    source_finding_id: r.sourceFindingId,
    created_at: r.createdAt.toISOString(),
    updated_at: r.updatedAt.toISOString(),
  };
}

/** Stored jsonb is read defensively: an element that no longer parses is dropped, never a 500 on the history page. */
function parseFindings(v: unknown): Finding[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const p = Finding.safeParse(x);
    return p.success ? [p.data] : [];
  });
}

/** How many stored array elements `parseFindings` / `parseDropped` skipped. */
export function unparsedCount(raw: unknown, kept: number): number {
  return Array.isArray(raw) ? raw.length - kept : 0;
}

function parseDropped(v: unknown): EvalRunResult['dropped'] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const p = Finding.safeParse((x as { finding?: unknown } | null)?.finding);
    return p.success
      ? [
          {
            finding: p.data,
            reason: String((x as { reason?: unknown }).reason ?? ''),
          },
        ]
      : [];
  });
}

const caseValues = (row: NewCaseRow) => ({
  name: row.name,
  inputDiff: row.input_diff,
  inputFiles: row.input_files,
  inputMeta: row.input_meta,
  expectedOutput: row.expected_output,
  notes: row.notes,
  sourceFindingId: row.source_finding_id,
});

/** Explicit scalar columns only: no snapshot, config or per-case data (AC-51). */
const run = t.evalRuns;
const casesDone = sql<number>`case when ${run.status} in ('queued','running')
  then (select count(*)::int from ${t.evalRunResults} r where r.run_id = ${run.id})
  else ${run.casesTotal} end`;
const summaryCols = {
  id: run.id,
  agentId: run.agentId,
  scope: run.scope,
  status: run.status,
  provider: run.provider,
  model: run.model,
  agentVersion: run.agentVersion,
  datasetHash: run.datasetHash,
  configHash: run.configHash,
  casesTotal: run.casesTotal,
  casesDone,
  casesPassed: run.casesPassed,
  erroredCases: run.erroredCases,
  recall: run.recall,
  precision: run.precision,
  groundingPassRate: run.groundingPassRate,
  invalidCitations: run.invalidCitations,
  tp: run.tp,
  fp: run.fp,
  fn: run.fn,
  costUsd: run.costUsd,
  tokensIn: run.tokensIn,
  tokensOut: run.tokensOut,
  durationMs: run.durationMs,
  error: run.error,
  createdAt: run.createdAt,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
};
type SummaryRow = { [K in keyof typeof summaryCols]: unknown } & {
  id: string;
  agentId: string;
  scope: 'all' | 'case';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  provider: string;
  model: string;
  agentVersion: number;
  datasetHash: string;
  configHash: string;
  casesTotal: number;
  casesDone: number;
  casesPassed: number;
  erroredCases: number;
  recall: number | null;
  precision: number | null;
  groundingPassRate: number | null;
  invalidCitations: number;
  tp: number;
  fp: number;
  fn: number;
  costUsd: number | null;
  tokensIn: number;
  tokensOut: number;
  durationMs: number | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

function toSummaryRecord(r: SummaryRow): RunSummaryRecord {
  return {
    id: r.id,
    agent_id: r.agentId,
    scope: r.scope,
    status: r.status,
    provider: r.provider,
    model: r.model,
    agent_version: r.agentVersion,
    dataset_version: r.datasetHash.slice(0, 8),
    config_version: r.configHash.slice(0, 8),
    cases_total: r.casesTotal,
    cases_done: Number(r.casesDone),
    cases_passed: r.casesPassed,
    errored_cases: r.erroredCases,
    recall: r.recall,
    precision: r.precision,
    grounding_pass_rate: r.groundingPassRate,
    invalid_citations: r.invalidCitations,
    tp: r.tp,
    fp: r.fp,
    fn: r.fn,
    cost_usd: r.costUsd,
    tokens_in: r.tokensIn,
    tokens_out: r.tokensOut,
    duration_ms: r.durationMs,
    error: r.error,
    created_at: r.createdAt.toISOString(),
    started_at: iso(r.startedAt),
    finished_at: iso(r.finishedAt),
    dataset_hash: r.datasetHash,
    config_hash: r.configHash,
  };
}

export class EvalRepository implements EvalCaseStore, EvalCaseListing, EvalFindingReader, EvalRunStore, EvalReadModel {
  constructor(
    protected readonly db: Db,
    /** Receives counts only, never stored content (L-1). */
    private readonly log?: {
      warn(obj: Record<string, unknown>, msg: string): void;
    },
  ) {}

  // ---- cases -------------------------------------------------------------

  private scoped(ws: string) {
    return and(eq(t.evalCases.workspaceId, ws), eq(t.evalCases.ownerKind, 'agent'));
  }

  async listByAgent(ws: string, agentId: string): Promise<EvalCase[]> {
    const rows = await this.db
      .select()
      .from(t.evalCases)
      .where(and(this.scoped(ws), eq(t.evalCases.ownerId, agentId)))
      .orderBy(t.evalCases.createdAt, t.evalCases.id);
    return rows.map(toCase);
  }

  async get(ws: string, caseId: string): Promise<EvalCase | null> {
    const [row] = await this.db
      .select()
      .from(t.evalCases)
      .where(and(this.scoped(ws), eq(t.evalCases.id, caseId)));
    return row ? toCase(row) : null;
  }

  async findBySourceFinding(ws: string, agentId: string, findingId: string): Promise<EvalCase | null> {
    const [row] = await this.db
      .select()
      .from(t.evalCases)
      .where(and(this.scoped(ws), eq(t.evalCases.ownerId, agentId), eq(t.evalCases.sourceFindingId, findingId)))
      .limit(1);
    return row ? toCase(row) : null;
  }

  async insert(ws: string, agentId: string, row: NewCaseRow): Promise<EvalCase> {
    const [created] = await this.db
      .insert(t.evalCases)
      .values({
        workspaceId: ws,
        ownerKind: 'agent',
        ownerId: agentId,
        ...caseValues(row),
      })
      .returning();
    return toCase(created!);
  }

  async update(ws: string, caseId: string, row: NewCaseRow): Promise<EvalCase | null> {
    const [updated] = await this.db
      .update(t.evalCases)
      .set({ ...caseValues(row), updatedAt: new Date() })
      .where(and(this.scoped(ws), eq(t.evalCases.id, caseId)))
      .returning();
    return updated ? toCase(updated) : null;
  }

  async remove(ws: string, caseId: string): Promise<boolean> {
    const rows = await this.db
      .delete(t.evalCases)
      .where(and(this.scoped(ws), eq(t.evalCases.id, caseId)))
      .returning({ id: t.evalCases.id });
    return rows.length > 0;
  }

  async listWithLastResult(ws: string, agentId: string): Promise<EvalCaseListItem[]> {
    const cases = await this.listByAgent(ws, agentId);
    if (cases.length === 0) return [];
    const res = t.evalRunResults;
    const latest = await this.db
      .selectDistinctOn([res.caseId], {
        caseId: res.caseId,
        runId: res.runId,
        status: res.status,
        expected: res.expected,
        got: res.got,
        durationMs: res.durationMs,
        costUsd: res.costUsd,
      })
      .from(res)
      .innerJoin(run, eq(run.id, res.runId))
      .where(
        and(
          eq(run.workspaceId, ws),
          eq(run.agentId, agentId),
          inArray(
            res.caseId,
            cases.map((c) => c.id),
          ),
        ),
      )
      .orderBy(res.caseId, desc(run.createdAt));
    const byCase = new Map(latest.map((l) => [l.caseId, l]));
    return cases.map((c) => {
      const l = byCase.get(c.id);
      return {
        ...c,
        last_result: l
          ? {
              run_id: l.runId,
              status: l.status,
              expected: l.expected,
              got: l.got,
              duration_ms: l.durationMs,
              cost_usd: l.costUsd,
            }
          : null,
      };
    });
  }

  // ---- finding context (draft) ------------------------------------------

  async getFindingContext(ws: string, findingId: string): Promise<FindingContext | null> {
    const [row] = await this.db
      .select({
        f: t.findings,
        agentId: t.reviews.agentId,
        reviewHead: t.reviews.headSha,
        prId: t.reviews.prId,
        prTitle: t.pullRequests.title,
        prBody: t.pullRequests.body,
        filesHead: t.pullRequests.filesHeadSha,
      })
      .from(t.findings)
      .innerJoin(t.reviews, eq(t.reviews.id, t.findings.reviewId))
      .innerJoin(t.pullRequests, eq(t.pullRequests.id, t.reviews.prId))
      .where(and(eq(t.findings.id, findingId), eq(t.reviews.workspaceId, ws)));
    if (!row) return null;
    const [file] = await this.db
      .select({ patch: t.prFiles.patch })
      .from(t.prFiles)
      .where(and(eq(t.prFiles.prId, row.prId), eq(t.prFiles.path, row.f.file)))
      .limit(1);
    return {
      finding: {
        id: row.f.id,
        title: row.f.title,
        file: row.f.file,
        start_line: row.f.startLine,
        end_line: row.f.endLine,
        severity: row.f.severity as Severity,
        category: row.f.category as FindingCategory,
        accepted_at: iso(row.f.acceptedAt),
        dismissed_at: iso(row.f.dismissedAt),
      },
      review: { agent_id: row.agentId, head_sha: row.reviewHead },
      patch: file?.patch ?? null,
      pr: {
        title: row.prTitle,
        body: row.prBody,
        files_head_sha: row.filesHead,
      },
    };
  }

  // ---- runs: write side --------------------------------------------------

  async insertRun(rec: NewRunRecord): Promise<{ id: string; status: 'queued' }> {
    const [row] = await this.db
      .insert(run)
      .values({
        workspaceId: rec.workspaceId,
        agentId: rec.agentId,
        scope: rec.scope,
        status: 'queued',
        provider: rec.provider,
        model: rec.model,
        agentVersion: rec.agentVersion,
        datasetHash: rec.datasetHash,
        configHash: rec.configHash,
        agentConfig: rec.agentConfig,
        casesSnapshot: rec.casesSnapshot,
        casesTotal: rec.casesTotal,
      })
      .returning({ id: run.id });
    return { id: row!.id, status: 'queued' };
  }

  async findActiveRun(ws: string, agentId: string): Promise<{ id: string } | null> {
    const [row] = await this.db
      .select({ id: run.id })
      .from(run)
      .where(and(eq(run.workspaceId, ws), eq(run.agentId, agentId), inArray(run.status, ['queued', 'running'])))
      .limit(1);
    return row ?? null;
  }

  async getRunForExecution(runId: string): Promise<ExecutionRun | null> {
    const [row] = await this.db
      .select({
        id: run.id,
        workspaceId: run.workspaceId,
        agentId: run.agentId,
        scope: run.scope,
        agentConfig: run.agentConfig,
        casesSnapshot: run.casesSnapshot,
      })
      .from(run)
      .where(eq(run.id, runId));
    if (!row) return null;
    return {
      ...row,
      agentConfig: row.agentConfig as ExecutionRun['agentConfig'],
      casesSnapshot: row.casesSnapshot as SnapshotCase[],
    };
  }

  async markRunning(runId: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(run)
      .set({ status: 'running', startedAt: at })
      .where(and(eq(run.id, runId), eq(run.status, 'queued')))
      .returning({ id: run.id });
    return rows.length > 0;
  }

  async saveResult(runId: string, r: EvalRunResult): Promise<void> {
    await this.db.insert(t.evalRunResults).values({
      runId,
      caseId: r.case_id,
      caseName: r.name,
      status: r.status,
      findings: r.findings,
      dropped: r.dropped,
      tp: r.tp,
      fp: r.fp,
      fn: r.fn,
      invalidCitations: r.invalid_citations,
      expected: r.expected,
      got: r.got,
      pass: r.pass,
      durationMs: r.duration_ms,
      tokensIn: r.tokens_in,
      tokensOut: r.tokens_out,
      costUsd: r.cost_usd,
      error: r.error,
    });
  }

  async finishRun(runId: string, f: FinishRun): Promise<void> {
    await this.db
      .update(run)
      .set({
        status: f.status,
        error: f.error,
        recall: f.recall,
        precision: f.precision,
        groundingPassRate: f.grounding_pass_rate,
        invalidCitations: f.invalid_citations,
        tp: f.tp,
        fp: f.fp,
        fn: f.fn,
        casesPassed: f.cases_passed,
        erroredCases: f.errored_cases,
        costUsd: f.cost_usd,
        tokensIn: f.tokens_in,
        tokensOut: f.tokens_out,
        durationMs: f.duration_ms,
        finishedAt: f.finished_at,
      })
      .where(eq(run.id, runId));
  }

  /** Boot reaper (AC-22): the process owning every queued/running row is dead. */
  async reapInterrupted(at: Date): Promise<number> {
    const rows = await this.db
      .update(run)
      .set({ status: 'failed', error: 'interrupted', finishedAt: at })
      .where(inArray(run.status, ['queued', 'running']))
      .returning({ id: run.id });
    return rows.length;
  }

  // ---- runs: read side ---------------------------------------------------

  async getRunDetail(ws: string, runId: string): Promise<RunDetailRecord | null> {
    const [summary] = await this.db
      .select({ ...summaryCols, agentConfig: run.agentConfig })
      .from(run)
      .where(and(eq(run.id, runId), eq(run.workspaceId, ws)));
    if (!summary) return null;
    const rows = await this.db
      .select()
      .from(t.evalRunResults)
      .where(eq(t.evalRunResults.runId, runId))
      .orderBy(t.evalRunResults.caseName);
    const results: EvalRunResult[] = rows.map((r) => {
      const findings = parseFindings(r.findings);
      const dropped = parseDropped(r.dropped);
      const lost = unparsedCount(r.findings, findings.length) + unparsedCount(r.dropped, dropped.length);
      if (lost > 0)
        this.log?.warn({ runId, caseId: r.caseId, lost }, 'eval result had stored entries that no longer parse');
      return {
        case_id: r.caseId,
        name: r.caseName,
        status: r.status,
        findings,
        dropped,
        tp: r.tp,
        fp: r.fp,
        fn: r.fn,
        invalid_citations: r.invalidCitations,
        expected: r.expected,
        got: r.got,
        pass: r.pass,
        duration_ms: r.durationMs,
        tokens_in: r.tokensIn,
        tokens_out: r.tokensOut,
        cost_usd: r.costUsd,
        error: r.error,
      };
    });
    return {
      ...toSummaryRecord({
        ...(summary as unknown as SummaryRow),
        casesDone: results.length,
      }),
      agent_config: summary.agentConfig as RunDetailRecord['agent_config'],
      results,
    };
  }

  async listRuns(ws: string, agentId: string, opts: { limit: number; days?: number }): Promise<RunSummaryRecord[]> {
    const since = opts.days ? new Date(Date.now() - opts.days * 86_400_000) : null;
    const rows = await this.db
      .select(summaryCols)
      .from(run)
      .where(
        and(
          eq(run.workspaceId, ws),
          eq(run.agentId, agentId),
          eq(run.scope, 'all'),
          since ? gte(run.createdAt, since) : undefined,
        ),
      )
      .orderBy(desc(run.createdAt))
      .limit(opts.limit);
    return rows.map((r) => toSummaryRecord(r as unknown as SummaryRow));
  }

  async caseCounts(ws: string, agentIds: string[]): Promise<Map<string, number>> {
    if (agentIds.length === 0) return new Map();
    const rows = await this.db
      .select({ ownerId: t.evalCases.ownerId, n: sql<number>`count(*)::int` })
      .from(t.evalCases)
      .where(and(this.scoped(ws), inArray(t.evalCases.ownerId, agentIds)))
      .groupBy(t.evalCases.ownerId);
    return new Map(rows.map((r) => [r.ownerId, Number(r.n)]));
  }

  async listAgents(ws: string): Promise<{ id: string; name: string; model: string }[]> {
    return this.db
      .select({ id: t.agents.id, name: t.agents.name, model: t.agents.model })
      .from(t.agents)
      .where(eq(t.agents.workspaceId, ws))
      .orderBy(t.agents.name);
  }
}
