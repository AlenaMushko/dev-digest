/**
 * Manual sensitivity run (AC-44). `pnpm eval:sensitivity --confirm-isolated`
 * spends real tokens: never part of CI or `verify:l06`.
 *
 * Copies the seeded Security Reviewer (config, skills, cases) into a throw-away
 * `eval-sensitivity-<ts>` agent and varies only that agent's system prompt.
 * The user's own agents are never edited.
 */
import 'dotenv/config';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray, like } from 'drizzle-orm';
import { loadConfig } from '../src/platform/config.js';
import { Container } from '../src/platform/container.js';
import { createDb } from '../src/db/client.js';
import * as t from '../src/db/schema.js';
import { DEFAULT_WORKSPACE_NAME } from '../src/db/seed.js';
import { createEvalService } from '../src/modules/eval/wiring.js';
import {
  MARK_IN_PROGRESS,
  MARK_PENDING_EVIDENCE,
  SENSITIVITY_PREFIX,
  buildVariants,
  isInconclusive,
  isStaleLeftover,
  renderReport,
  type LeftoverAgent,
  type VariantName,
  type VariantRow,
} from '../src/modules/eval/sensitivity-prompts.js';

const SOURCE_AGENT = 'Security Reviewer';
const REPORT_PATH = join(fileURLToPath(new URL('.', import.meta.url)), '../../specs/eval-pipeline/sensitivity-report.md');
const PARTIAL_PATH = REPORT_PATH.replace(/\.md$/, '.partial.md');
const POLL_TIMEOUT_MS = 30 * 60 * 1000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Everything the run needs from the outside world; faked in tests. */
export interface SensitivityOps {
  now(): Date;
  listLeftovers(): Promise<LeftoverAgent[]>;
  deleteAgent(agentId: string): Promise<void>;
  /** Copies the source agent (config, skills, cases) under `name`; returns its id, case count and original prompt. */
  createThrowaway(name: string): Promise<{ agentId: string; cases: number; prompt: string }>;
  /** Only ever called with a throw-away agent id. */
  setPrompt(agentId: string, prompt: string): Promise<void>;
  /** Starts a run over all cases and waits for a terminal state. */
  runAll(agentId: string): Promise<Omit<VariantRow, 'variant'> & { status: string }>;
  markPendingEvidence(agentId: string): Promise<void>;
  /** True when an evidence report already exists (it must never be overwritten silently). */
  reportExists(): Promise<boolean>;
  writeReport(markdown: string): Promise<void>;
  /** Keeps the rows of already-paid variants when a later one fails. */
  writePartial(markdown: string): Promise<void>;
  log(message: string): void;
}

/** AC-44 safety: only a local, non-production database and an explicit flag. */
export function assertIsolated(env: { nodeEnv?: string; databaseUrl: string; confirmed: boolean }): void {
  if (!env.confirmed) throw new Error('Refusing to run: pass --confirm-isolated (this spends real LLM tokens).');
  if (env.nodeEnv === 'production') throw new Error('Refusing to run: NODE_ENV is production.');
  let host: string;
  try {
    host = new URL(env.databaseUrl).hostname;
  } catch {
    throw new Error('Refusing to run: DATABASE_URL is not a valid URL.');
  }
  if (!LOCAL_HOSTS.has(host)) throw new Error(`Refusing to run: database host "${host}" is not local.`);
}

/** Reaps stale, idle, in-progress throw-away agents only. Returns the deleted ids. */
export async function cleanupLeftovers(ops: SensitivityOps): Promise<string[]> {
  const now = ops.now();
  const reaped: string[] = [];
  for (const a of await ops.listLeftovers()) {
    if (!isStaleLeftover(a, now)) continue;
    await ops.deleteAgent(a.id);
    reaped.push(a.id);
  }
  return reaped;
}

export async function runSensitivity(
  ops: SensitivityOps,
  opts: { force?: boolean; signal?: AbortSignal } = {},
): Promise<{ agentId: string; rows: VariantRow[] }> {
  // M-2: checked before anything is created or paid for.
  if (!opts.force && (await ops.reportExists())) {
    throw new Error('Refusing to run: sensitivity-report.md already exists (recorded evidence). Pass --force to replace it.');
  }
  await cleanupLeftovers(ops);
  const { agentId, cases, prompt: original } = await ops.createThrowaway(`${SENSITIVITY_PREFIX}${ops.now().getTime()}`);
  const prompts = buildVariants(original);
  const rows: VariantRow[] = [];
  const run = async (variant: VariantName, prompt: string) => {
    ops.log(`running ${variant}…`);
    await ops.setPrompt(agentId, prompt);
    const interrupted = new Promise<never>((_, reject) => {
      if (opts.signal?.aborted) reject(new Error('Interrupted'));
      opts.signal?.addEventListener('abort', () => reject(new Error('Interrupted')), { once: true });
    });
    // On interruption the run itself is left alone (its snapshot is frozen); only waiting stops.
    const { status, ...r } = await Promise.race([ops.runAll(agentId), interrupted]);
    if (status !== 'succeeded') throw new Error(`Variant "${variant}" ended as ${status}; the report would be misleading.`);
    rows.push({ variant, ...r });
    // Incremental: paid results survive even if the process is killed before the end.
    await ops.writePartial(renderReport(rows, { generatedAt: ops.now().toISOString(), agentId, cases }));
  };
  try {
    await run('baseline', prompts.baseline);
    await run('changed', prompts.changed);
    await run('bad', prompts.bad);
    if (isInconclusive(rows[0]!, rows[1]!, rows[2]!)) await run('baseline 2', prompts.baseline);
  } catch (err) {
    throw err;
  } finally {
    // AC-44: restore the original prompt even when a run failed.
    await ops.setPrompt(agentId, original);
  }
  await ops.writeReport(renderReport(rows, { generatedAt: ops.now().toISOString(), agentId, cases }));
  await ops.markPendingEvidence(agentId);
  return { agentId, rows };
}

/** `--cleanup <agentId>`: deletes one throw-away agent, same safety checks. */
export async function cleanupAgent(ops: SensitivityOps, agentId: string): Promise<void> {
  const found = (await ops.listLeftovers()).find((a) => a.id === agentId);
  if (!found) throw new Error('No eval-sensitivity-* agent with that id in this workspace; nothing deleted.');
  if (found.hasActiveRun) throw new Error('That agent has an active run; nothing deleted.');
  await ops.deleteAgent(agentId);
}

async function realOps(): Promise<{ ops: SensitivityOps; close: () => Promise<void> }> {
  const config = loadConfig();
  const handle = createDb(config.databaseUrl, { max: 4 });
  const { db } = handle;
  const container = new Container(config, db);
  const service = createEvalService(container);
  const [ws] = await db.select().from(t.workspaces).where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
  if (!ws) throw new Error('Default workspace not found; run pnpm db:seed first.');
  const workspaceId = ws.id;
  const agents = container.agentsRepo;
  const poll = async (runId: string) => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const r = await service.getRun(workspaceId, runId);
      if (r.status !== 'queued' && r.status !== 'running') return r;
      if (Date.now() > deadline) throw new Error(`Run ${runId} did not finish within ${POLL_TIMEOUT_MS / 60000} minutes.`);
      await new Promise((res) => setTimeout(res, 2000));
    }
  };

  const ops: SensitivityOps = {
    now: () => new Date(),
    log: (m) => console.log(m),
    async listLeftovers() {
      const rows = await db
        .select()
        .from(t.agents)
        .where(and(eq(t.agents.workspaceId, workspaceId), like(t.agents.name, `${SENSITIVITY_PREFIX}%`)));
      const ids = rows.map((r) => r.id);
      const active = ids.length
        ? await db
            .select({ id: t.evalRuns.agentId })
            .from(t.evalRuns)
            .where(and(inArray(t.evalRuns.agentId, ids), inArray(t.evalRuns.status, ['queued', 'running'])))
        : [];
      const busy = new Set(active.map((a) => a.id));
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        createdAt: r.createdAt,
        hasActiveRun: busy.has(r.id),
      }));
    },
    async deleteAgent(agentId) {
      // eval_cases has no FK to agents, so they go in the same transaction.
      await db.transaction(async (tx) => {
        await tx.delete(t.evalCases).where(and(eq(t.evalCases.ownerKind, 'agent'), eq(t.evalCases.ownerId, agentId)));
        await tx.delete(t.evalRuns).where(eq(t.evalRuns.agentId, agentId));
        await tx.delete(t.agents).where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, agentId)));
      });
    },
    async createThrowaway(name) {
      const src = (await agents.list(workspaceId)).find((a) => a.name === SOURCE_AGENT);
      if (!src) throw new Error(`Seeded agent "${SOURCE_AGENT}" not found; run pnpm db:seed first.`);
      const copy = await agents.insert({
        workspaceId,
        name,
        description: MARK_IN_PROGRESS,
        provider: src.provider,
        model: src.model,
        systemPrompt: src.systemPrompt,
        outputSchema: src.outputSchema ?? undefined,
        strategy: src.strategy,
        enabled: false,
      });
      await agents.setSkills(copy.id, await agents.skillIdsForAgent(src.id));
      const cases = await service.listCases(workspaceId, src.id);
      for (const c of cases) {
        await service.createCase(workspaceId, copy.id, {
          name: c.name,
          input_diff: c.input_diff,
          input_files: c.input_files ?? null,
          input_meta: c.input_meta ?? null,
          expected_output: c.expected_output,
          notes: c.notes ?? null,
        });
      }
      return { agentId: copy.id, cases: cases.length, prompt: src.systemPrompt };
    },
    async setPrompt(agentId, prompt) {
      const a = await agents.getById(workspaceId, agentId);
      if (!a || !a.name.startsWith(SENSITIVITY_PREFIX)) throw new Error('Refusing to edit a non-throw-away agent.');
      await agents.update(workspaceId, agentId, { systemPrompt: prompt });
    },
    async runAll(agentId) {
      const { run_id } = await service.startRun(workspaceId, agentId, {});
      const r = await poll(run_id);
      return {
        status: r.status,
        recall: r.recall,
        precision: r.precision,
        grounding_pass_rate: r.grounding_pass_rate,
        invalid_citations: r.invalid_citations,
        cost_usd: r.cost_usd,
        model: r.model,
        config_version: r.config_version,
        dataset_version: r.dataset_version,
      };
    },
    async markPendingEvidence(agentId) {
      await agents.update(workspaceId, agentId, { description: MARK_PENDING_EVIDENCE });
    },
    async reportExists() {
      return existsSync(REPORT_PATH);
    },
    async writeReport(md) {
      writeFileSync(REPORT_PATH, md);
    },
    async writePartial(md) {
      writeFileSync(PARTIAL_PATH, md);
    },
  };
  return { ops, close: handle.close };
}

async function main(argv: string[]): Promise<void> {
  const config = loadConfig();
  assertIsolated({ nodeEnv: process.env.NODE_ENV, databaseUrl: config.databaseUrl, confirmed: argv.includes('--confirm-isolated') });
  const { ops, close } = await realOps();
  const cleanupIdx = argv.indexOf('--cleanup');
  try {
    if (cleanupIdx >= 0) {
      const id = argv[cleanupIdx + 1];
      if (!id) throw new Error('--cleanup needs an agent id');
      await cleanupAgent(ops, id);
      console.log(`deleted ${id}`);
      return;
    }
    const ac = new AbortController();
    for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
    const { agentId } = await runSensitivity(ops, { force: argv.includes('--force'), signal: ac.signal });
    console.log(`report written to ${REPORT_PATH}; throw-away agent ${agentId} kept (delete with --cleanup ${agentId})`);
  } finally {
    await close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
