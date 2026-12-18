# Plan: Multi-Agent Review
Plan for: multi-agent-review
Spec: specs/multi-agent-review/spec.md
Created: 2026-12-18
Status: approved
Mode: standard
Execution: single-agent — (a) two independent tracks with disjoint files after Wave 0: HELD (backend `server/`, ui `client/`); (b) more than 6 tasks: HELD (22); (c) wall-clock matters more than tokens: NOT HELD (no such instruction; the session must not assume parallel subagents, and every extra implementer re-pays the spec/plan context). Mixed criteria resolved to the default. Optional later: after Wave 0 + RED the backend track (T4–T13) and the ui track (T14–T21) share no file (T22, the e2e flow, runs after both), so a two-implementer split is safe if the user asks for speed.
Arch plan review: required — adds a server module (`multi-agent`) and a port on the reviews executor, reshapes contracts in `vendor/shared`, adds a migration, touches security-critical globs (`server/src/modules/**/repository*`, `server/src/db/migrations/**`, `*/src/vendor/shared/**`) and spans 2 packages

## Goal
Let a reviewer launch 1–8 agents on one PR as one persisted, idempotent multi-agent run that executes under a per-run (L) and per-process (G) limit, shows history-based estimates before launch, and compares agents in Columns, Tabs + detail and a deterministic "Where agents disagree" block. `POST /pulls/:id/review`, MCP, `ci/` and `agent-runner/` stay untouched.

## Non-goals
- Everything under the spec's "Non-goals" (Compose Review drawer, memory/eval back ends, Reply to author, Cancel all, run deletion UI, personas/icons, LLM matching, stored grouping, Per-Agent Stats, multi-replica, accrued cost of failed runs).
- No change in `ci/`, `agent-runner/`, `mcp/src/**` or MCP contracts, `scripts/agent/**`, the harness or the guard; nothing of the parallel feature `export-to-ci`. Allowed by the user (plan review 2026-12-18), nothing else: the regression test `mcp/test/review-compat.test.ts` with its fixture `mcp/test/fixtures/review-start.json` (AC-110); the e2e flow `e2e/flows/09-multi-agent-launch.flow.json` (AC-42); and a minimal credential guard in `scripts/e2e.sh` (blocker B1). No `SECRETS_PATH`, no server config change.
- No new runtime dependency (NFR-9). The executor today is a plain sequential `for` loop (`run-executor.ts:131`); T8 extends that executor with the repo's existing `p-queue` dependency (already used in `platform/jobs.ts`), it does not add a second executor (G24).
- No move of existing code: `RunTraceDrawer` is imported cross-route, not moved (Decision D4).
- No production code, migrations or tests are written in this planning step.

## Requirements review
Fourteen gaps are resolved below. Two needed a minimal spec amendment (A-1, A-2); the user approved both on 2026-12-18 and they are applied to `spec.md`, which was re-approved with `specs.py approve --by-user`.

| # | Gap | Affected | Repository evidence | Resolution | Task | Verification | Spec change |
|---|---|---|---|---|---|---|---|
| 1 | Zod would answer 422, spec needs 400 | AC-3, AC-72 | `server/INSIGHTS.md` "A min(1) on a body path…"; `reviews/routes.ts:32` parses `/review` manually | D1: the new route declares NO body or header schema, so no route-level 422 can fire first; the service `safeParse`s `MultiAgentRunRequest` and the key and throws `AppError(code, msg, 400)`. Only this route; global validation and other endpoints untouched; the input is still fully validated (1–8 uuid, distinct, key charset/length) | T10, T13 | `multi-agent-run.it.test.ts` AC-3/AC-72: a malformed body, 0 and 9 ids, duplicates and a bad key each give 400 with the spec code, and nothing is persisted | none |
| 2 | AC-42 is e2e, was deferred | AC-42 | `e2e/AGENTS.md` flows = `wait --url/--text`; seed has 3 agents and PR #482 (`server/src/db/seed.ts:231`) | Kept in this plan as T22: flow `09-multi-agent-launch` (PR page → picker → 2 agents → Run → URL `/multi-agent?pr=…&run=…`) plus the RTL AC-42 test in `AgentPicker.test.tsx`. Flow sits last in filename order, so earlier read-only flows are unaffected. AC-42 asks for launch + navigation only (`200` then the URL), not a successful LLM completion; runs that end `failed` without a key satisfy it. Safety by the `scripts/e2e.sh` credential guard (B1, resolved) | T22 | flow runs under `npm run e2e:hermetic`; locator strings fixed after T15/T20 | none |
| 3 | AC-110 needs an mcp test, was deferred | AC-110, NFR-8 | `mcp/src/api/schemas.ts:52` `StartReviewSchema` (MCP does NOT use `ReviewRunResponse`); `mcp/test/api-client.test.ts:44` already feeds a hand-written body; `mcp/test/support/fake-api.ts` | Stays in the plan. Server side: `review-compat.it.test.ts` posts `{agentId}` and asserts exactly one run and the exact key set `{runs:[{run_id,agent_id,agent_name}]}`. MCP side: new `mcp/test/review-compat.test.ts` parses a literal body with that same key set through `StartReviewSchema` and through `ApiClient.startReview` with a fake `fetch`. One verified fixture is the single source: `mcp/test/fixtures/review-start.json` (the body shape `{runs:[{run_id,agent_id,agent_name}]}`). The server it-test reads that file and asserts the REAL `/review` response has the same key set and value types, so a production response change fails the server test; the mcp test parses the same file through `StartReviewSchema` and `ApiClient.startReview`, so a schema change fails the mcp test. No two independent hand-written fixtures. No production MCP code or contract changes. Typecheck alone is not the verification | T8 (+ locked mcp test) | `npm test` in `mcp`; `pnpm exec vitest run test/review-compat.it.test.ts` in `server` | none |
| 4 | AC-67 is "manual" in the matrix, lint wants a test | AC-67 | `scripts/check-contracts.sh` | `cmd: contracts` stays the gate and is kept unchanged. The locked test compares both `observability.ts` copies byte for byte AND `safeParse`s the new shapes (9 ids, duplicate ids, a bad status) so it asserts behaviour, not only equality. It is green after Wave 0 by construction (allow-green) | T1 | `multi-agent-contracts.test.ts`; `scripts/check-contracts.sh` | none |
| 5 | Rate limit is off under `NODE_ENV=test` | AC-7 | `server/src/app.ts:127-129`, `BuildAppOptions.config` `app.ts:31-35` | The AC-7 test builds an isolated app with `config.nodeEnv='development'`, mock LLM, no GitHub/indexing/background jobs wired (the same overrides other it-tests use); 11 launches in a minute → the 11th is 429 | T13 | `multi-agent-run.it.test.ts` AC-7 | none |
| 6 | NFR-6 matrix says keyboard checks via `userEvent` | NFR-6 | `client/INSIGHTS.md` "@testing-library/user-event is not installed"; NFR-9 | No dependency added. RTL `fireEvent.keyDown`/`focus()`/`tabIndex` and role/`aria-*` assertions cover what jsdom can; they do NOT prove real browser tab order, focus rings or screen-reader output. A manual keyboard + screen-reader pass is required and recorded in the PR | T15, T17–T20 | RTL tests named "NFR-6 …" + the manual checklist in the PR (real keyboard navigation and a screen-reader spot check) | **A-1 applied** |
| 7 | i18n keys unnamed | NFR-7, AC-48, AC-100 and others | `client/messages/en/runs.json` (103 leaf keys checked): no collision for the new names; `conflicts.empty`, `conflicts.title`, `conflicts.didNotFlag`, `column.noFindings`, `page.noAgents.*`, `page.noRun.*`, `page.running` ALREADY exist | T3 lists the exact new keys. `conflicts.emptyConflicts` is dropped: the existing `conflicts.empty` ("No conflicts — the agents agree…") is reused. Naming follows the existing `runs.<area>.<key>` pattern | T3 | AC-173 cleanup test + `typecheck`; a test that every new key is referenced | none |
| 8 | AC-100 text overlaps | AC-100, AC-48, AC-52 | spec AC-100 | Approved precedence (A-2, applied to AC-100): N = 0 → no text (run button disabled); N = 1 → `singleAgent` regardless of L and G; N ≥ 2 and min(L, G) = 1 → `sequential`; N ≥ 2 and min(L, G) ≥ 2 → `parallel` with limit min(L, G) | T14, T16, T20 | `multi-agent.test.ts` (`runMode`) table test covering all three labels, including N=1 with L=G=1, plus the Configure run and results RTL tests | **A-2 applied** |
| 9 | AC-111 needs the pre-feature DB state | AC-111, AC-132, EC-48 | `server/src/db/migrate.ts:19,30` always migrates to latest | The locked it-test finds the target migration in `meta/_journal.json` by its tag suffix `_multi_agent_runs` (exactly one entry, else it fails loudly), copies `server/src/db/migrations` to a temp dir with the journal cut at the entry just before it (so it is correct whether the file is `0018_…` or `0019_…`; nothing hard-codes `0017`), migrates there, INSERTs a `multi_agent_runs` row and an `agent_runs` row (+ a `reviews`/finding hanging off it), then applies the real latest migrations and asserts: backfilled values, both unique indexes exist and accept a new launch for that PR, FK `ON DELETE SET NULL` works, CHECK rejects a bad status, pre-existing `agent_runs` values are identical except the new null columns. A final-schema check alone is not accepted | T2 | `multi-agent-migration.it.test.ts` | none |
| 10 | NFR-2 benchmark opt-in | NFR-2 | spec NFR-2 | Free (non-locked) tests that skip without `PERF=1`; result recorded in the PR; not a gate | T6, T13 | `PERF=1` run | none |
| 11 | G-table order | — | spec | cosmetic, no action | — | — | none |
| 12 | `useRunReview` fate | AC-106 | only caller `RunReviewDropdown.tsx` | T21 removes it with `RunReviewInput` | T21 | grep expect 0 | none |
| 13 | Comments name `RunReviewDropdown` | AC-106 | `PrDetailView.tsx:3`, `hooks/reviews.ts:167` | T21 rewords both | T21 | AC-106 test | none |
| 14 | Picker lacks `repoId` | AC-42 | `PrDetailHeader.tsx:9-19` | `useParams()` in the picker, no prop change | T15 | AC-42 RTL test | none |

**Spec amendments (user-approved 2026-12-18, applied):** A-1 NFR-6 keyboard checks use RTL `fireEvent` + focus assertions (matrix row and wording updated; the manual accessibility pass stays mandatory and is not replaced by jsdom). A-2 AC-100 precedence N = 1 → `singleAgent`; N ≥ 2 and min(L, G) = 1 → `sequential`; else `parallel`. `spec.md` was set back to draft, amended, and re-approved via `specs.py approve --by-user`.

No AC without an id was found; every AC-1..AC-173 has a Verification row (plan_lint check).

## Decisions (standard)
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | Who refuses bad input (AC-3, AC-72) | (a) Fastify body/header schema; (b) service `safeParse` + `AppError(...,400)` | **(b)** | (a) answers 422 and breaks locked tests; (b) is a documented exception to the "no manual parse" convention, same as `/review` | `server/INSIGHTS.md` "A min(1) on a body path…", "Use a bare AppError for 400; ValidationError is 422"; `routes.ts:32` |
| D2 | Where the child `agent_runs` rows are inserted (AC-2, AC-68) | (a) multi-agent repository inserts parent + children in one `db.transaction` with the `createAgentRun` column shape plus `multi_agent_run_id`; (b) tx-bound `ReviewRepository` via a container factory | **(a)** | spec says the multi-agent module owns creation and never calls the reviews repository; (a) duplicates 7 column assignments of `createAgentRun` (`run.repo.ts:117-140`), kept in step by a comment + the AC-2 it-test | spec §Ownership; `server/INSIGHTS.md` "Cross-module atomic writes…" |
| D3 | Process-wide limit G | (a) one `PQueue({concurrency: G})` exposed by the Container as `multiAgentSlots` behind a reviews port `AgentSlotQueue`; (b) module-level singleton | **(a)** | per app instance = per process (A1); test apps get their own queue; no global state across tests | `server/src/platform/container.ts:77-111`; `platform/jobs.ts:1,40` |
| D4 | `RunTraceDrawer` reuse (R4) | (a) cross-route import through the folder barrel `@/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer` (its `index.ts`, never the file); (b) move to `src/components` | **(a)** | no move of existing code (memory rule "skills: no migrations"); the import crosses routes, accepted for one consumer | `RunTraceDrawer.tsx:19-36`; spec R4 |
| D5 | Run-error redaction point (AC-107, AC-171) | (a) `RunBus.publish` redacts `msg` of `error` events + executor redacts the persisted `error`; (b) only `RunLogger` | **(a)** | one choke point for buffer, SSE, trace log and the `RunLogger` stdout mirror (uses the returned event); platform→`modules/_shared` import: accepted only while `run-error-redact.ts` stays a pure function (no I/O, no imports from modules); T5.A grep enforces it (architecture review F11) | `platform/sse.ts:52-60`; `platform/run-logger.ts:50-53`; `run-executor.ts:80-99,360-378` |
| D6 | First-terminal-wins for linked runs (AC-125) | (a) `completeAgentRun(..., { onlyIfRunning: true })` used only for linked jobs; (b) change all runs | **(a)** | standalone behaviour unchanged (NFR-8); the queued-cancel check reads the DB status, not only the bus flag | `run.repo.ts:142-177`; `server/INSIGHTS.md` "cancelRun: runBus.complete() clears the cancel flag…" |
| D7 | Unique-violation mapping (AC-6, AC-70) | (a) on any 23505 re-read by idempotency key first (200/422), then the running run (409); (b) branch on constraint name only | **(a)** | which index Postgres reports first is not guaranteed for a concurrent same-key request; (a) is order-independent | `server/INSIGHTS.md` "Detect unique violations through the Drizzle error cause chain" |
| D8 | `multi_agent_runs.status` integrity | (a) Drizzle text enum + CHECK constraint; (b) text enum only | **(a)** | additive, cheap; matches "one of" in the spec | spec §Data model |
| D9 | Shared launch flow (picker + Configure run) | (a) one hook `useMultiAgentLaunch` in `lib/hooks/multi-agent.ts` (key per action, retry with same key, toasts, navigation); (b) duplicate in both components | **(a)** | one place for AC-43/74/96/97; mutation uses `meta: { inlineError: true }` so the global toast does not duplicate | `client/INSIGHTS.md` "Don't toast mutation errors in components" (+ update) |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0 (T1). Zod 3; explicit `.nullable()`; no `.default()` on response shapes (`server/INSIGHTS.md` "A response schema with .default() rewrites the reply").
- Commands run from inside the package dir (pnpm: server, client; npm: reviewer-core, mcp). Server unit: `pnpm exec vitest run --exclude '**/*.it.test.ts'`; integration: `pnpm exec vitest run .it.test`. Tests importing `test/helpers/pg.ts` end in `.it.test.ts` and live in `server/test/`.
- Schema policy: additive only; new columns nullable except `status`, `agent_count`, `concurrency_limit` (backfilled first); no rename, no drop, no type change; no down migration (spec §Migration requirements).
- Client: data only through `src/lib/hooks/*` and `src/lib/api.ts`; `import type` from `@devdigest/shared` (value import breaks the Next build, `client/INSIGHTS.md`); UI from `@devdigest/ui`; text in `messages/en/*.json`; tests use `fireEvent`; no per-hook `retry`.
- Reuse list: `ReviewService` + `ReviewRunExecutor`, `RunBus`/SSE, `useRunEvents`, `useAgents`, `usePulls`, `useFindingAction` route, `formatUsd`, `NO_VALUE`, `RunTraceDrawer`, vendor/ui `Checkbox`, `Tabs`, `Dropdown`, `Toggle`, `EmptyState`.
- Untouched: `POST /pulls/:id/review` shapes, `RunRequest`, `ReviewRunResponse`, `mcp/**`, `reviewer-core/**` (no edit planned), `ci/`, `agent-runner/`.

## Interfaces (standard)
Contracts — `contracts/observability.ts`, both copies (T1; consumed by T9–T21; stubbed n/a):
- `MultiAgentRunRequest` = object `{ agent_ids: array of uuid strings, min 1, max 8, refine distinct }` — NEW.
- `MultiAgentRunStatus` = enum `running|done|partial|failed`; `CostStatus` = enum `complete|partial|unknown`; `AgentColumnStatus` = enum `queued|running|done|failed|cancelled`; `FindingGroupKind` = enum `conflict|coverage_gap|agreement`; `ConflictReason` = enum `severity|category`; `GroupTakeState` = enum `flagged|did_not_flag|pending|failed|cancelled` — NEW.
- `AgentColumn` (reshaped) `{ run_id, agent_id|null, agent_name|null, provider|null, model|null, status: AgentColumnStatus, error|null, verdict|null, score int|null, summary|null, duration_ms int|null, cost_usd|null, findings: FindingRecord[] }` — existing name, new shape.
- `GroupTake` `{ run_id, agent_id|null, agent_name|null, state: GroupTakeState, severity: Severity|null, category: FindingCategory|null, finding_ids: string[] }`; `FindingGroup` `{ id, file, start_line, end_line, title, kind, conflict_reasons: ConflictReason[], pending: boolean, takes: GroupTake[] }` — NEW; `Conflict`, `ConflictTake` removed (no consumer, G9). `AgentColumnFinding` left as is.
- `MultiAgentRun` (reshaped) `{ id, pr_id, pr_number nullish, ran_at, status, completed_at|null, recovered_at|null, elapsed_ms|null, agent_count, concurrency_limit, global_concurrency_limit, total_cost_usd|null, cost_status, cost_known_count, columns: AgentColumn[], groups: FindingGroup[], ungrouped_finding_ids: string[] }`.
- `MultiAgentRunSummary` `{ id, ran_at, status, agent_count, elapsed_ms|null, total_cost_usd|null, cost_status }`; `AgentRunEstimate` `{ agent_id, provider, model, duration_sample_size, avg_duration_ms|null, cost_sample_size, avg_cost_usd|null }`; `AgentRunEstimates` `{ concurrency_limit, global_concurrency_limit, window, agents: AgentRunEstimate[] }` — NEW.

Server:
- `AppConfig.multiAgentConcurrency: number`, `AppConfig.multiAgentGlobalConcurrency: number` — existing `server/src/platform/config.ts`; field stubs T1, implemented T4, consumed T10–T13.
- `AgentSlotQueue = { add(task: () => Promise<void>): Promise<unknown> }` — NEW in `server/src/modules/reviews/ports.ts` (T1); `Container.multiAgentSlots: AgentSlotQueue` getter — NEW (T4), consumed T8.
- `redactRunError(msg: string): string` — NEW `server/src/modules/_shared/run-error-redact.ts`; stubbed T1, implemented T5, consumed by `RunBus.publish` and the executor.
- `ExecuteRunsOptions = { multiAgentRunId?: string; perRunLimit?: number; processSlots?: AgentSlotQueue }` and `ReviewRunExecutor.executeRuns(workspaceId, pull, repo, jobs, logger?, opts?: ExecuteRunsOptions): Promise<void>` — existing method, new optional param; signature T1, behaviour T8.
- Reviews repository functions (`run.repo.ts`, facade methods of the same name on `ReviewRepository`) — NEW, T7: `markRunStarted(db, runId, at: Date)`, `getRunStatus(db, runId): Promise<string|null>`, `runMultiAgentLink(db, workspaceId, runId): Promise<string|null|undefined>` (undefined = no such run), `listLinkedRuns(db, workspaceId, multiAgentRunId): Promise<LinkedRunRow[]>` (agent_runs ⟕ agents ⟕ run_traces `trace->'config'->>'agent'` ⟕ reviews by `run_id`), `failRunningLinkedRuns(db, multiAgentRunId, error): Promise<number>`, `recentDoneLocalRuns(db, workspaceId, q: { agentId; provider; model; limit }): Promise<{ durationMs: number|null; costUsd: number|null }[]>`; existing `completeAgentRun` gains `opts?: { onlyIfRunning?: boolean }`. `review.repo.ts`: `reviewMultiAgentLink(db, workspaceId, reviewId): Promise<string|null|undefined>`, `findingsForMultiRun(db, workspaceId, multiAgentRunId): Promise<AttributedFindingRow[]>` (one query findings ⋈ reviews ⋈ agent_runs, AC-36).
- `ReviewService` — existing class, NEW methods (T7, executor wiring T8): `executeLinkedRuns(input: { workspaceId; prId; multiAgentRunId; perRunLimit; jobs: { agent: AgentRow; runId: string }[] }, logger?): Promise<void>` (stub throws in T1), `linkedRuns(workspaceId, multiAgentRunId): Promise<LinkedRunView[]>`, `findingAttribution(workspaceId, multiAgentRunId): Promise<{ finding_id; agent_id: string|null; run_id: string; multi_agent_run_id: string }[]>`, `failRunningLinkedRuns(multiAgentRunId, message): Promise<number>`, `runHistory(workspaceId, agent: { id; provider; model }, limit): Promise<{ duration_ms: number|null; cost_usd: number|null }[]>`, `pullSummary(workspaceId, prId): Promise<{ id: string; number: number } | null>`; `deleteRun` / `deleteReview` throw `AppError('run_in_multi_agent_run'|'review_in_multi_agent_run', msg, 409)` for linked rows. `LinkedRunView` = `{ run_id, agent_id, agent_name, provider, model, status, started_at: string|null, error, verdict, score, summary, duration_ms, cost_usd, findings: FindingRecord[] }`.
- `server/src/modules/multi-agent/ports.ts` — NEW (T1): `StoredMultiRun`, `MultiAgentRunStore` { `findByIdempotencyKey(workspaceId, key)`, `findRunningForPull(workspaceId, prId)`, `createWithChildren(input: { workspaceId; prId; agents: { id; provider; model }[]; concurrencyLimit; idempotencyKey: string|null; requestHash: string }): Promise<{ multiRun: StoredMultiRun; runIds: string[] }>`, `getById(workspaceId, id)`, `listForPull(workspaceId, prId)`, `finalize(id, status, completedAt): Promise<boolean>`, `listRunning()`, `markRecovered(id, status, recoveredAt): Promise<boolean>` }, `UniqueLaunchConflict` error class, `LinkedReviewRuns` (subset of the `ReviewService` methods above), `AgentDirectory` { `list(workspaceId): Promise<AgentRow[]>` }, `MultiAgentDeps` { store, reviews, agents, limits: { perRun; global }, now: () => Date, logger? }.
- `MultiAgentRunService` — NEW `service.ts` (stub T1; T10–T12): `launch(workspaceId, prId, body: unknown, idempotencyKey: string|undefined, logger?): Promise<MultiAgentRun>`, `get(workspaceId, id): Promise<MultiAgentRun>`, `listForPull(workspaceId, prId): Promise<MultiAgentRunSummary[]>`, `estimates(workspaceId): Promise<AgentRunEstimates>`, `finalize(id): Promise<void>`, `recoverOnBoot(): Promise<number>`.
- Pure domain — NEW (stubs T1): `domain/grouping.ts` `groupFindings(input: { runs: { run_id; agent_id: string|null; agent_name: string|null; status: AgentColumnStatus; findings: FindingRecord[] }[] }): { groups: FindingGroup[]; ungrouped_finding_ids: string[] }`, `normalizePath(p: string): string|null`, `titleTokens(t: string): Set<string>`, `titleSimilarity(a: string, b: string): number|null` (T6); `domain/lifecycle.ts` `finalStatus(statuses: string[]): 'done'|'partial'|'failed'`, `costSummary(runs: { status: string|null; cost_usd: number|null }[]): { total_cost_usd: number|null; cost_status: CostStatus; cost_known_count: number }`, `columnStatus(stored: string|null, startedAt: string|null): AgentColumnStatus`, `elapsedMs(ranAt: Date, completedAt: Date|null, recoveredAt: Date|null): number|null`, `requestHash(prId: string, agentIds: string[]): string`, `isValidIdempotencyKey(k: string): boolean` (T10/T11); `domain/estimates.ts` `summarizeHistory(rows: { duration_ms: number|null; cost_usd: number|null }[]): Omit<AgentRunEstimate, 'agent_id'|'provider'|'model'>` (T12).
- `createMultiAgentRunService(container): MultiAgentRunService` — NEW `wiring.ts` (stub T1, real T13), consumed by `routes.ts` and `app.ts`.
- Routes (T1 stub handlers throw `NOT_IMPLEMENTED`, real T13): `POST /pulls/:id/multi-agent-run`, `GET /multi-agent-runs/:id`, `GET /pulls/:id/multi-agent-runs`, `GET /agents/run-estimates`.

Client:
- `api.post<T>(path, body?, init?: { headers?: Record<string, string> })` — existing `client/src/lib/api.ts:67-68`, additive param (T14).
- `queryKeys.runEstimates()`, `queryKeys.multiAgentRun(id)`, `queryKeys.prMultiAgentRuns(prId)` — NEW in `keys.ts` (T14).
- `client/src/lib/hooks/multi-agent.ts` — NEW (stubs T3, real T14): `useRunEstimates()`, `useMultiAgentRun(id: string|null)` (refetch 4000 ms while `status === 'running'`), `usePrMultiAgentRuns(prId: string|null)`, `useMultiAgentFindingAction(multiRunId: string|null)` (POST accept/dismiss, patches the cached run), `useMultiAgentLaunch(repoId: string): { launch(prId: string, agentIds: string[]): Promise<void>; retry(): Promise<void>; canRetry: boolean; isPending: boolean }`.
- `client/src/lib/multi-agent.ts` — NEW (stubs T3, real T14): `estimateTotals(input: { agents: AgentRunEstimate[]; selectedIds: string[]; concurrencyLimit: number; globalConcurrencyLimit: number }): { cost_usd: number|null; cost_status: CostStatus; cost_known: number; duration_ms: number|null; duration_status: 'known'|'partial'|'unknown' }`, `runMode(n: number, l: number, g: number): { key: 'parallel'|'singleAgent'|'sequential'|null; limit: number }`, `launchErrorKey(err: unknown): 'inProgress'|'invalid'|'notFound'|'keyReused'|'rateLimited'|'network'`, `parseView(v: string|null): 'columns'|'tabs'`.
- `formatDurationMs(ms: number): string` — NEW in existing `client/src/lib/format.ts` (T14).
- Components (stub = renders `null`, T3): `AgentPicker({ prId, warnMerged, onRunStart, onRunsStarted })`, `ConfigureRunView({ repoId })`, `MultiAgentView({ repoId })`, `AgentColumns({ run, onViewTrace })`, `AgentTabs({ run, onViewTrace })`, `DisagreementBlock({ run })`.
- i18n keys (T3): see T3 Steps.

## Locked acceptance tests (standard)
Written by `test-writer` after Wave 0 (T1–T3) and before T4, then locked (`lock_tests.py lock`); none is in any task's Files owned. Every case name carries the AC id(s) it asserts (`it("AC-9 …")`; one case may cover several ACs only when it asserts each of them and names all ids — `lock_tests`/acceptance match by id substring). A test that merely mentions an AC without asserting its expected behaviour is not coverage; `plan-verifier` checks that. Fakes: deferred fake LLM + in-flight counters (no sleeps), `src/adapters/mocks.ts`, frozen time only for `completed_at` / `recovered_at` / polling.
| Test file (NEW) | Covers (AC ids) | Lane | Needs stubs from |
|---|---|---|---|
| `server/test/multi-agent-contracts.test.ts` | AC-67 | unit (reads both `observability.ts` copies, compares bytes; `safeParse` rejects 9 ids, duplicate ids, a bad status) | T1 |
| `server/test/multi-agent-config.test.ts` | AC-15, AC-79, AC-121, AC-122 | unit (`loadConfig(env)`) | T1 (AppConfig fields) |
| `server/test/run-error-redaction.test.ts` | AC-107, AC-171 | unit (`RunBus`, `RunLogger`, executor failure path with fakes) | T1 (`redactRunError`) |
| `server/test/multi-agent-executor.test.ts` | AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-75, AC-76, AC-77, AC-78, AC-80, AC-81, AC-113, AC-117, AC-118, AC-119, AC-123, AC-124 (NFR-1, NFR-3) | unit (executor with fakes; AC-9/AC-75 assert the max active EQUALS the limit for N > limit, so the sequential executor is RED) | T1 (`ExecuteRunsOptions`, `AgentSlotQueue`) |
| `server/test/multi-agent-grouping.test.ts` | AC-27, AC-28, AC-29, AC-30, AC-31, AC-37, AC-88, AC-89, AC-90, AC-91, AC-92, AC-112, AC-138, AC-139, AC-140, AC-141, AC-142, AC-143, AC-144 (NFR-4) | unit | T1 (`groupFindings`, `normalizePath`, `titleTokens`, `titleSimilarity`) |
| `server/test/multi-agent-service.test.ts` | AC-16, AC-17, AC-69, AC-86, AC-115, AC-126 (NFR-5, NFR-10) | unit (fake store with open/close-recording transaction, fake `LinkedReviewRuns`, logger spy) | T1 (`MultiAgentRunService`, ports) |
| `server/test/multi-agent-run.it.test.ts` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-19, AC-20, AC-21, AC-35, AC-36, AC-68, AC-70, AC-71, AC-72, AC-73, AC-87, AC-98, AC-105, AC-116, AC-120, AC-128, AC-129 | it (Docker; mock LLM; AC-7 app built with `nodeEnv: 'development'`; AC-68 via a temporary trigger failing the 2nd linked insert) | T1 (routes) |
| `server/test/multi-agent-lifecycle.it.test.ts` | AC-18, AC-82, AC-125, AC-127 | it | T1 (`recoverOnBoot`, `finalize`) |
| `server/test/multi-agent-integrity.it.test.ts` | AC-83, AC-84, AC-85, AC-109, AC-130, AC-131 | it | T1, T2 |
| `server/test/multi-agent-migration.it.test.ts` | AC-111, AC-132 | it (temp migrations folder cut just before the `*_multi_agent_runs` journal entry, found by tag; pre-existing `multi_agent_runs` + `agent_runs` rows; then latest; asserts backfill, CHECK, both indexes, FK SET NULL, unchanged old data — see gap 9) | T2 |
| `server/test/multi-agent-estimates.it.test.ts` | AC-22, AC-23, AC-95 | it | T1 (route) |
| `server/test/review-compat.it.test.ts` | AC-8, AC-110, AC-114 (NFR-8) | it (`POST /review {all:true}` and `{agentId}`; body parses with `ReviewRunResponse`, exactly one run for `{agentId}`, and its key set and value types equal `mcp/test/fixtures/review-start.json`, the shared fixture) | — |
| `mcp/test/review-compat.test.ts` | AC-110 (NFR-8) | mcp unit (npm): the shared fixture `mcp/test/fixtures/review-start.json` parses with `StartReviewSchema` and through `ApiClient.startReview` with a fake `fetch` (fixture file is owned by the mcp test, read by the server it-test); a copy without `agent_name` is rejected. Green by construction (allow-green); it is the guard that fails if the server body shape drifts | — |
| `client/src/lib/multi-agent.test.ts` | AC-24, AC-100, AC-133 (NFR-4) | client (`runMode`: N=0, N=1 with L,G ≥ 2, N=1 with L=G=1, N=3 with L=1 or G=1, N=3 L=4 G=8) | T3 |
| `client/src/lib/hooks/multi-agent.test.ts` | AC-62, AC-102, AC-170 | client (fake timers; assert data with `vi.waitFor`) | T3 |
| `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` | AC-26, AC-38, AC-39, AC-40, AC-41, AC-42, AC-43, AC-44, AC-74, AC-96, AC-97, AC-136, AC-145, AC-146, AC-147, AC-148, AC-149, AC-150, AC-154, AC-172 | client | T3 |
| `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.test.tsx` | AC-25, AC-26, AC-43, AC-45, AC-46, AC-47, AC-48, AC-49, AC-50, AC-96, AC-100, AC-101, AC-134, AC-135, AC-136, AC-148, AC-151, AC-152, AC-153, AC-154 | client | T3 |
| `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.test.tsx` | AC-51, AC-52, AC-53, AC-54, AC-61, AC-64, AC-65, AC-99, AC-100, AC-101, AC-104, AC-137, AC-153, AC-155, AC-156, AC-157, AC-158, AC-159, AC-160, AC-161, AC-166, AC-167 | client (mocked fetch + EventSource) | T3 |
| `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.test.tsx` | AC-55, AC-56, AC-63, AC-103, AC-162, AC-163 | client (mocked EventSource) | T3 |
| `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.test.tsx` | AC-57, AC-58, AC-59, AC-60, AC-164, AC-165, AC-168 (NFR-6 keyboard) | client | T3 |
| `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.test.tsx` | AC-32, AC-33, AC-34, AC-93, AC-94, AC-108, AC-169 | client | T3 |
| `client/src/components/app-shell/helpers.multi-agent.test.ts` | AC-66 | client | — |
| `client/src/test/multi-agent-cleanup.test.ts` | AC-106, AC-173 (NFR-7) | client (fs: no `RunReviewDropdown` dir/import/test under `client/src`; every `prReview.runReview.*` key is used by `AgentPicker.tsx`; every spec-named `runs.*` key exists; `fan-out via p-queue` absent) | T3 |

What "22" counts: the table lists **23 locked test FILES** (12 server, 10 client, 1 mcp) — `lock_tests.py` locks files, not cases. The number of cases is known only after the RED step (at least one per covered AC group); it is reported then. The e2e flow (T22) is not a vitest file and is not locked.

RED gate: `red_check.py --files <all of the above> --allow-green` with the tests that prove unchanged or Wave-0-delivered behaviour: AC-8, AC-11, AC-12, AC-13, AC-67, AC-78, AC-84, AC-85, AC-110, AC-111, AC-114, AC-118, AC-130, AC-131, AC-132. Every other test must fail on an assertion or `NOT_IMPLEMENTED`, never on a missing import.

## Waves (single-agent: execute in this order)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 contracts + server stubs → T2 migration + schema → T3 client stubs + i18n | — |
| RED (track `test`) | `test-writer` writes the 23 locked files; `red_check.py`; `lock_tests.py lock` | Wave 0 |
| 1 (backend) | T4 config + process slots; T5 run-error redaction; T6 grouping; T7 reviews repository/service | RED |
| 2 (backend) | T8 executor; T9 multi-agent store | T4, T5, T7 / T2 |
| 3 (backend) | T10 launch; T12 estimates | T9, T7 |
| 4 (backend) | T11 lifecycle + reads | T6, T8, T10 |
| 5 (backend) | T13 routes, wiring, boot recovery | T4, T10, T11, T12 |
| 1 (ui) | T14 api, keys, hooks, helpers | RED |
| 2 (ui) | T15 picker; T16 Configure run; T17 Columns; T18 Tabs; T19 disagreement block | T14 |
| 3 (ui) | T20 results page shell | T17, T18, T19 |
| 4 (ui) | T21 NAV + cleanup | T15, T20 |
| 5 (both) | T22 e2e launch flow + credential guard (AC-42) | T13, T15, T20, T21 |

Single-agent order: T1, T2, T3, RED, T4, T5, T6, T7, T8, T9, T10, T12, T11, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22. The ui track needs only Wave 0 + RED (mocked fetch), so it may also run before the backend track.

## Tasks

### T1 — Contracts, server stubs and executor signature (Wave 0)
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** reshape the observability contracts in both copies and add every server symbol the locked tests import as a typed stub, without behaviour change.
- **Covers:** AC-67
- **Files owned:** modify: `server/src/vendor/shared/contracts/observability.ts`, `client/src/vendor/shared/contracts/observability.ts`, `server/src/platform/config.ts` (AppConfig fields only), `server/src/modules/reviews/ports.ts` (AgentSlotQueue), `server/src/modules/reviews/run-executor.ts` (signature only), `server/src/modules/reviews/service.ts` (executeLinkedRuns stub), `server/src/modules/index.ts` · create: `server/src/modules/_shared/run-error-redact.ts`, `server/src/modules/multi-agent/ports.ts`, `server/src/modules/multi-agent/constants.ts`, `server/src/modules/multi-agent/service.ts`, `server/src/modules/multi-agent/repository.ts`, `server/src/modules/multi-agent/wiring.ts`, `server/src/modules/multi-agent/routes.ts`, `server/src/modules/multi-agent/domain/grouping.ts`, `server/src/modules/multi-agent/domain/lifecycle.ts`, `server/src/modules/multi-agent/domain/estimates.ts` · unit tests (free): none
- **Read-only context:** `server/src/vendor/shared/contracts/observability.ts:1-86`, `server/src/vendor/shared/contracts/findings.ts:11-62`, `server/src/vendor/shared/contracts/review-api.ts:16`, `server/src/platform/config.ts:15-123`, `server/src/modules/reviews/run-executor.ts:55-66`, `server/src/modules/index.ts:1-49`, `scripts/check-contracts.sh`
- **Steps:** 1. Edit server `observability.ts` exactly per §Interfaces (import `FindingCategory` from `./findings.js`, `FindingRecord` from `./review-api.js`; first Grep `observability` in `review-api.ts` to rule out an import cycle); remove `Conflict`/`ConflictTake`, keep `AgentColumnFinding`, `AgentStats`, curator shapes untouched; export inferred types. 2. Copy the file byte for byte to the client copy; Grep the barrel `index.ts` of both copies to confirm `observability` is re-exported. 3. Add `multiAgentConcurrency` and `multiAgentGlobalConcurrency` to `AppConfig` and set both to `Number.NaN` in `loadConfig` with a `NOT_IMPLEMENTED (T4)` comment (env parsing comes in T4). 4. Add `AgentSlotQueue` to `reviews/ports.ts`; add `ExecuteRunsOptions` and the trailing optional `opts` param to `executeRuns` (unused for now). 5. Add `ReviewService.executeLinkedRuns` with the §Interfaces signature, body `throw new Error('NOT_IMPLEMENTED')`. 6. Create the multi-agent files with §Interfaces signatures; every function/method body throws `NOT_IMPLEMENTED`; `routes.ts` registers the four routes with handlers that throw it; `wiring.ts` builds the service from the container. 7. Register `multiAgent` in `modules/index.ts`. 8. Run contracts check + the three typechecks.
- **Insights to read:** `server/INSIGHTS.md` › "Server contract changes are not mirrored into the client copy" — edit both copies in one step; › "Read the zod skill as Zod 3, not v4" — Zod 3 API; › "A response schema with .default() rewrites the reply" — no `.default()`; › "Put `createXService(container)` in routes.ts or wiring.ts, not service.ts" — factory in `wiring.ts`.
- **Skills:** `zod`, `onion-architecture`
- **Risk:** high — contract change in two copies (security-critical glob); drift breaks `mcp` typecheck and CI
- **Acceptance (typed):**
  - [T1.A1] cmd: contracts
  - [T1.A2] cmd: typecheck server
  - [T1.A3] cmd: typecheck client
  - [T1.A4] cmd: typecheck mcp
  - [T1.A5] grep: `export const MultiAgentRunRequest` in `server/src/vendor/shared/contracts/observability.ts` expect =1
  - [T1.A6] grep: `export const FindingGroup ` in `client/src/vendor/shared/contracts/observability.ts` expect =1
  - [T1.A7] grep: `export const (Conflict|ConflictTake) ` in `server/src/vendor/shared/contracts/observability.ts` expect 0
  - [T1.A8] file: `server/src/modules/multi-agent/domain/grouping.ts` exists
  - [T1.A9] grep: `multiAgent` in `server/src/modules/index.ts` expect >=1
  - [T1.A10] test: `server/test/multi-agent-contracts.test.ts` :: "AC-67"
  - Note: T1.A10 is verified after RED (the locked file does not exist when T1 ends).
- **Verify (local, targeted):** `scripts/check-contracts.sh`; `pnpm typecheck` in `server` and `client`; `npm run typecheck` in `mcp`.

### T2 — Migration: link column, multi-run lifecycle columns, partial unique indexes (Wave 0)
- **Track:** backend · **Wave:** 0 · **Depends on:** T1
- **Goal:** additive migration `0018_multi_agent_runs` with backfill, generated (planned here, not created in this step).
- **Covers:** AC-111, AC-132, AC-85, AC-130
- **Files owned:** modify: `server/src/db/schema/runs.ts`, `server/src/db/migrations/meta/_journal.json` · create: `server/src/db/migrations/0018_multi_agent_runs.sql`, `server/src/db/migrations/meta/0018_snapshot.json` · unit tests (free): none
- **Read-only context:** `server/src/db/schema/runs.ts:1-53`, `server/src/db/migrations/0017_cheerful_mach_iv.sql`, `server/drizzle.config.ts`, `server/src/db/migrate.ts:19-30`
- **Steps:** 1. Schema `agentRuns`: add `multiAgentRunId` uuid nullable, FK → `multiAgentRuns.id` `onDelete: 'set null'`, plus a plain index; add `startedAt` timestamptz nullable. Declare `multiAgentRuns` before `agentRuns` or use the lazy `references(() => …)` form already used in the file. 2. Schema `multiAgentRuns`: add `status` text enum (`running|done|partial|failed`) not null default `running`, `completedAt`/`recoveredAt` timestamptz nullable, `agentCount`/`concurrencyLimit` integer not null, `idempotencyKey` text nullable, `requestHash` text nullable; CHECK `multi_agent_runs_status_check` on the four values (D8); partial unique index `multi_agent_runs_running_pr_uq` on (`pr_id`) WHERE `status = 'running'`; partial unique index `multi_agent_runs_ws_idem_uq` on (`workspace_id`, `idempotency_key`) WHERE `idempotency_key IS NOT NULL`. 3. `pnpm db:generate --name multi_agent_runs`. 4. Hand-order the generated SQL so a non-empty table migrates: add `status` with its default, add `agent_count`/`concurrency_limit` nullable; `UPDATE multi_agent_runs SET status='failed', agent_count=0, concurrency_limit=1` (every row present at migration time is pre-existing); then `SET NOT NULL` on both ints; then the CHECK; then both unique indexes; then the `agent_runs` columns, FK and index (no default, so existing `agent_runs` rows stay null). 5. **Numbering:** drizzle-kit numbers by the journal of THIS branch (next free = `0018`). The parallel worktree `emdash-export-to-ci-vsmz1` already holds an untracked-by-us `0018_lame_jackpot.sql` (read-only observation, not touched). Whichever branch merges second must regenerate its migration with the next number (`0019_…`) and re-run the migration test; before the implementation commit re-read `meta/_journal.json` and `git log origin/main -- server/src/db/migrations`. Never hand-renumber a migration that was already applied somewhere. 6. `pnpm db:migrate` against the dev DB only when the user runs the implementation (not in planning); never edit `0000`–`0017`.
- **Insights to read:** `server/INSIGHTS.md` › "Dev DB after the 0012/0013 merge: record 0013 instead of resetting" — never reset a dev DB; › "\"Failed query\" toast on a new route = dev DB missed a migration, and 5xx leaked SQL" — run `pnpm db:migrate` before manual checks.
- **Skills:** `postgresql-table-design`, `onion-architecture`
- **Risk:** high — migration (security-critical glob); a wrong statement order fails on a non-empty table or lets old rows block launches (EC-48)
- **Acceptance (typed):**
  - [T2.A1] cmd: typecheck server
  - [T2.A2] file: `server/src/db/migrations/0018_multi_agent_runs.sql` exists
  - [T2.A3] grep: `WHERE .*status.* = 'running'` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect >=1
  - [T2.A4] grep: `idempotency_key" IS NOT NULL|idempotency_key IS NOT NULL` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect >=1
  - [T2.A5] grep: `ON DELETE set null|ON DELETE SET NULL` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect >=1
  - [T2.A6] grep: `DROP (TABLE|COLUMN)|ALTER COLUMN .* TYPE` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect 0
  - [T2.A7] test: `server/test/multi-agent-migration.it.test.ts` :: "AC-111"
  - [T2.A8] test: `server/test/multi-agent-migration.it.test.ts` :: "AC-132"
  - [T2.A9] test: `server/test/multi-agent-integrity.it.test.ts` :: "AC-130"
  - [T2.A11] grep: `ADD COLUMN "(agent_count|concurrency_limit)" integer NOT NULL` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect 0
  - [T2.A12] grep: `(CREATE UNIQUE INDEX|ADD CONSTRAINT|SET NOT NULL)` in `server/src/db/migrations/0018_multi_agent_runs.sql` expect >=3
  - [T2.A10] semantic: the backfill UPDATE runs before the running-per-PR unique index is created, and no pre-existing `agent_runs` value changes (risk: high)
  - Note: the generated SQL must not put `NOT NULL` on `agent_count`/`concurrency_limit` before the UPDATE (T2.A11); the SQL file number may become `0019` if `export-to-ci` merges first (the T2.A2 path then changes accordingly — update the plan, do not weaken the check).
- **Verify (local, targeted):** `pnpm typecheck` in `server`; `pnpm exec vitest run test/multi-agent-migration.it.test.ts` (after RED).

### T3 — Client stubs, i18n strings and page titles (Wave 0)
- **Track:** ui · **Wave:** 0 · **Depends on:** T1
- **Goal:** create every client symbol the locked tests import as a stub, and all new UI strings, so RED fails on assertions.
- **Covers:** —
- **Files owned:** modify: `client/messages/en/runs.json`, `client/messages/en/meta.json` · create: `client/src/lib/multi-agent.ts`, `client/src/lib/hooks/multi-agent.ts`, `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.tsx`, `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/index.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/index.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/index.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/index.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/index.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/index.ts` · unit tests (free): none
- **Read-only context:** `client/messages/en/runs.json:1-145`, `client/messages/en/meta.json`, `client/messages/en/shell.json:17-26` (nav label `multi-agent` already present), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/index.ts`
- **Steps:** 1. Stubs with §Interfaces signatures: functions/hooks throw `NOT_IMPLEMENTED`; components are `"use client"` and return `null`; `index.ts` re-exports like neighbouring folders. 2. Add to `runs.json` (keep every existing key): `estimate.{costPartial ("+ {known}/{total} agents with data"), durationUnknown, noData, scope, approx ("≈ {value}")}`, `picker.{run ("Run multi-agent review ({count})"), clear, disabled}`, `errors.{inProgress, invalid, notFound, keyReused, rateLimited, network, loadFailed, retry}`, `page.{notFound, recovered, costTotal ("{cost} total"), costPartial, costUnknown, costScope, singleAgent, sequential, parallel ("parallel fan-out (limit {limit})"), selectAll, pickPrFirst, configure, configureTitle, agentsCount, runSelector}`, `column.{deletedAgent, failedNoReason, liveIdle}`, `actions.{learn, eval, learnSoon, evalSoon, accept, dismiss}`, `conflicts.{flagged, pending, failed, cancelled, needTwo, ungrouped ("{count, plural, one {# finding} other {# findings}} could not be grouped"), reason.severity, reason.category, showFindings}`; reuse the existing `conflicts.empty`, `conflicts.title`, `conflicts.didNotFlag`, `column.noFindings`, `page.noAgents.*`, `page.noRun.*`, `page.running` (no duplicates); replace `page.meta` with a string without "fan-out via p-queue" (NFR-7); counts use ICU plural. 3. Add `meta.json` titles `multiAgent` ("Multi-Agent Review") and `multiAgentNew` ("Configure run"). 4. Typecheck.
- **Insights to read:** `client/INSIGHTS.md` › "A view toggle must show the order actually rendered, not the stored preference" — ICU plural for counts; › "page.tsx is a server shell; the screen is a client *View" — the stubs are the client Views.
- **Skills:** `frontend-architecture`
- **Risk:** low — strings and inert stubs
- **Acceptance (typed):**
  - [T3.A1] cmd: typecheck client
  - [T3.A2] grep: `fan-out via p-queue` in `client/messages/en/runs.json` expect 0
  - [T3.A3] grep: `"needTwo"|"costScope"|"learnSoon"|"deletedAgent"` in `client/messages/en/runs.json` expect =4
  - [T3.A4] file: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.tsx` exists
- **Verify (local, targeted):** `pnpm typecheck` in `client`.

### T4 — Concurrency config and the process slot queue
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** parse and validate `MULTI_AGENT_CONCURRENCY` (1–8, default 4) and `MULTI_AGENT_GLOBAL_CONCURRENCY` (1–32, default 8) and expose one process-wide slot queue.
- **Covers:** AC-15, AC-79, AC-121, AC-122
- **Files owned:** modify: `server/src/platform/config.ts`, `server/src/platform/container.ts` · unit tests (free): none
- **Read-only context:** `server/src/platform/config.ts:15-123`, `server/src/platform/container.ts:77-176`, `server/src/platform/jobs.ts:1-45`
- **Steps:** 1. In `EnvSchema` add both vars as coerced ints with min/max and defaults; `loadConfig` maps them to the AppConfig fields (replace the T1 `NaN`). A bad value must throw at `loadConfig` with a message containing the variable name (Zod issue path carries it; assert the thrown text in the locked test, not the class). 2. Container getter `multiAgentSlots` returns one lazily created `new PQueue({ concurrency: config.multiAgentGlobalConcurrency })`, typed as `AgentSlotQueue` (D3).
- **Insights to read:** `server/INSIGHTS.md` › "Read the zod skill as Zod 3, not v4".
- **Skills:** `onion-architecture`, `zod`
- **Risk:** normal — boot-time config; wrong bounds would fail boot
- **Acceptance (typed):**
  - [T4.A1] cmd: typecheck server
  - [T4.A2] test: `server/test/multi-agent-config.test.ts` :: "AC-15"
  - [T4.A3] test: `server/test/multi-agent-config.test.ts` :: "AC-121"
  - [T4.A4] test: `server/test/multi-agent-config.test.ts` :: "AC-79"
  - [T4.A5] test: `server/test/multi-agent-config.test.ts` :: "AC-122"
  - [T4.A6] grep: `NOT_IMPLEMENTED` in `server/src/platform/config.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-config.test.ts` in `server`.

### T5 — Run-error redaction at the RunBus and the persisted error
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** mask secrets in every `error`-kind run event and in the persisted `agent_runs.error`, for all review runs, without changing event shapes.
- **Covers:** AC-107, AC-171, AC-105
- **Files owned:** modify: `server/src/modules/_shared/run-error-redact.ts`, `server/src/platform/sse.ts`, `server/src/platform/run-logger.ts` · unit tests (free): `server/test/run-error-redact-internal.test.ts`
- **Read-only context:** `server/src/modules/_shared/redact.ts:24-61`, `server/src/platform/sse.ts:51-60`, `server/src/platform/run-logger.ts:49-91`
- **Steps:** 1. Unit tests first for `redactRunError`: `sk-…` ≥ 20 chars, `Authorization: Bearer abc123`, `bearer xyz`, `X-API-KEY: k1`, text without secrets unchanged. 2. `redactRunError(msg)` = `redactText(msg).text`, then replace the value after `Authorization:`, `Bearer ` and `x-api-key:` (case-insensitive) with `[REDACTED]`; do not touch `REDACTION_PATTERNS`. 3. `RunBus.publish`: when `kind === 'error'`, build the event with `msg: redactRunError(msg)`; `runId`, `seq`, `t`, `data` unchanged (AC-171). 4. `RunLogger.event`: mirror the redacted text to the stdout logger for `error` events (use the event returned by `publish`). 5. The persisted `error` column is redacted in T8 (executor) — this task only provides the function.
- **Insights to read:** —
- **Skills:** `security`, `onion-architecture`
- **Risk:** high — secrets handling on a path every review run uses (L1)
- **Acceptance (typed):**
  - [T5.A1] cmd: typecheck server
  - [T5.A2] test: `server/test/run-error-redaction.test.ts` :: "AC-107"
  - [T5.A3] test: `server/test/run-error-redaction.test.ts` :: "AC-171"
  - [T5.A4] grep: `redactRunError` in `server/src/platform/sse.ts` expect >=1
  - [T5.A5] grep: `REDACTION_PATTERNS` in `server/src/modules/_shared/run-error-redact.ts` expect 0
  - [T5.A7] grep: `from '\.\./(reviews|multi-agent|findings)|fetch\(|readFile|process\.env` in `server/src/modules/_shared/run-error-redact.ts` expect 0
  - [T5.A6] semantic: no `error` event reaches the buffer, an SSE subscriber or the stdout mirror unredacted (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/run-error-redaction.test.ts test/run-error-redact-internal.test.ts` in `server`.

### T6 — Deterministic findings grouping (pure domain)
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** implement grouping definitions 1–13 of the spec as a pure function.
- **Covers:** AC-27, AC-28, AC-29, AC-30, AC-31, AC-37, AC-88, AC-89, AC-90, AC-91, AC-92, AC-112, AC-138, AC-139, AC-140, AC-141, AC-142, AC-143, AC-144
- **Files owned:** modify: `server/src/modules/multi-agent/domain/grouping.ts`, `server/src/modules/multi-agent/constants.ts` · unit tests (free): `server/test/multi-agent-grouping-perf.test.ts` (skips unless `PERF=1`; NFR-2 grouping median under 50 ms on 400 findings)
- **Read-only context:** spec §"Findings grouping and conflict semantics" items 1–13; `server/src/vendor/shared/contracts/findings.ts:11-62`
- **Steps:** 1. `normalizePath` (item 2), range validity (item 3), `titleTokens` with `[^\p{L}\p{N}]+` and the stop-word list in `constants.ts` (item 6), `titleSimilarity` returning null for an empty set (item 7), match = path ∧ overlap ∧ Jaccard ≥ `JACCARD_THRESHOLD` (0.5, inclusive). 2. Sort key (path, start, end, run request position, id); greedy complete-link into the earliest group whose every member matches. 3. Group id/span/title (item 10; severity order CRITICAL > WARNING > SUGGESTION from the `Severity` enum order), takes per run (item 11), kind + reasons + pending (item 12), output order (item 13), `ungrouped_finding_ids` sorted by finding id. 4. Only `done` runs contribute findings; output references ids only. No I/O, no `Date`, no randomness.
- **Insights to read:** —
- **Skills:** `onion-architecture`
- **Risk:** normal — pure logic, fully covered by the locked unit test
- **Acceptance (typed):**
  - [T6.A1] cmd: typecheck server
  - [T6.A2] test: `server/test/multi-agent-grouping.test.ts` :: "AC-27"
  - [T6.A3] test: `server/test/multi-agent-grouping.test.ts` :: "AC-91"
  - [T6.A4] test: `server/test/multi-agent-grouping.test.ts` :: "AC-37"
  - [T6.A5] test: `server/test/multi-agent-grouping.test.ts` :: "AC-143"
  - [T6.A6] grep: `from 'drizzle-orm'|from 'fastify'|Date\.now|Math\.random` in `server/src/modules/multi-agent/domain/grouping.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-grouping.test.ts` in `server`.

### T7 — Reviews repository and service: guards, linked reads, attribution, history
- **Track:** backend · **Wave:** 1 · **Depends on:** T2
- **Goal:** add the reviews-side data access the multi-agent module consumes through `ReviewService`, and the 409 guards on run/review deletion.
- **Covers:** AC-83, AC-84, AC-109, AC-131, AC-125, AC-36
- **Files owned:** modify: `server/src/modules/reviews/repository/run.repo.ts`, `server/src/modules/reviews/repository/review.repo.ts`, `server/src/modules/reviews/repository.ts`, `server/src/modules/reviews/service.ts` · unit tests (free): none
- **Read-only context:** `server/src/modules/reviews/repository/run.repo.ts:78-177`, `server/src/modules/reviews/repository/review.repo.ts:67-138`, `server/src/modules/reviews/helpers.ts` (`findingRowToDto`, `reviewToDto`), `server/src/modules/reviews/routes.ts:107-140`, `server/src/db/schema/reviews.ts:11-48`
- **Steps:** 1. Add the §Interfaces repository functions and facade methods. `completeAgentRun(..., { onlyIfRunning: true })` adds `status = 'running'` to the WHERE (D6). `listLinkedRuns` returns run + `started_at` + trace agent name + current agent name + the run's review (verdict, summary, score) + findings mapped with `findingRowToDto` (confirm the DTO parses with `FindingRecord`). `findingsForMultiRun` is ONE select joining findings → reviews (`run_id`) → agent_runs (`multi_agent_run_id`) (AC-36). `recentDoneLocalRuns`: `status='done' AND source='local' AND agent_id=? AND provider=? AND model=?`, `ORDER BY ran_at DESC LIMIT ?`. 2. `ReviewService`: add `linkedRuns`, `findingAttribution`, `failRunningLinkedRuns`, `runHistory`, `pullSummary`; `deleteRun` checks `runMultiAgentLink` first and throws `AppError('run_in_multi_agent_run', …, 409)` when non-null (nothing deleted); `deleteReview` checks `reviewMultiAgentLink` and throws `AppError('review_in_multi_agent_run', …, 409)`; standalone paths unchanged. Routes need no change (the global error handler renders `AppError`).
- **Insights to read:** `server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422" — local `AppError(..., 409)`; › "Read run cost from agent_runs.cost_usd, never re-price" — cost from `agent_runs.cost_usd`; › "Persisting a review and its findings as two inserts" — do not touch `insertReviewWithFindings`.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — repository files (security-critical glob), authz-relevant workspace scoping, historical-integrity guard
- **Acceptance (typed):**
  - [T7.A1] cmd: typecheck server
  - [T7.A2] test: `server/test/multi-agent-integrity.it.test.ts` :: "AC-83"
  - [T7.A3] test: `server/test/multi-agent-integrity.it.test.ts` :: "AC-84"
  - [T7.A4] test: `server/test/multi-agent-integrity.it.test.ts` :: "AC-109"
  - [T7.A5] test: `server/test/multi-agent-integrity.it.test.ts` :: "AC-131"
  - [T7.A6] test: `server/test/multi-agent-lifecycle.it.test.ts` :: "AC-125"
  - [T7.A7] grep: `run_in_multi_agent_run|review_in_multi_agent_run` in `server/src/modules/reviews/service.ts` expect =2
  - [T7.A8] semantic: every new reviews query filters by `workspace_id` where a workspace id is an input (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-integrity.it.test.ts` in `server` (Docker).

### T8 — Executor: per-run and process queues, queued state, started_at, safe cancel
- **Track:** backend · **Wave:** 2 · **Depends on:** T4, T5, T7
- **Goal:** run linked agents concurrently under L and G with FIFO slots, while `/review` keeps today's sequential path.
- **Covers:** AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-75, AC-76, AC-77, AC-78, AC-80, AC-81, AC-113, AC-114, AC-117, AC-118, AC-119, AC-123, AC-124, AC-8, AC-110
- **Files owned:** modify: `server/src/modules/reviews/run-executor.ts`, `server/src/modules/reviews/service.ts` (executeLinkedRuns body) · unit tests (free): `server/test/run-executor-queue-internal.test.ts`
- **Read-only context:** `server/src/modules/reviews/run-executor.ts:60-185,300-385`, `server/src/modules/reviews/service.ts:85-143`, `server/src/platform/sse.ts:26-35,76-83`, `server/test/run-executor-skills.test.ts` (fake container pattern)
- **Steps:** 1. Without `opts.perRunLimit`, keep the existing `for` loop byte-for-byte in behaviour (AC-78, AC-114). 2. With options: after the shared diff + intent (unchanged, once), create a per-run `PQueue({ concurrency: perRunLimit })`; for every job in request order publish `info` "Queued — waiting for a free slot" on its stream (AC-119); each per-run task does `processSlots.add(runAgent)`. Inside `runAgent`, before anything else: if `repo.getRunStatus(runId) === 'cancelled'` → `runBus.complete(runId)` (clears the re-armed flag) and return without provider resolution (AC-80, AC-123, AC-124); otherwise `repo.markRunStarted(runId, new Date())` (AC-113), log one line with the queued time (NFR-5), then `runOneAgent`. Await all per-run tasks with `Promise.allSettled`. 3. For linked jobs pass `{ onlyIfRunning: true }` to every `completeAgentRun` call, including `failAll` (AC-125, AC-81). 4. Pass the persisted `error` text through `redactRunError` in `failAll` and the `runOneAgent` catch (AC-107 persisted part). 5. `ReviewService.executeLinkedRuns`: load pull + repo (NotFoundError as in `runReview`), then `await executor.executeRuns(..., logger, { multiAgentRunId, perRunLimit, processSlots: container.multiAgentSlots })`.
- **Insights to read:** `server/INSIGHTS.md` › "cancelRun: runBus.complete() clears the cancel flag, so a live runner finishes as done and overwrites cancelled" — check the DB status for queued runs and complete the bus on skip; › "Make test wait helpers throw on timeout" — no silent waits in internal tests.
- **Skills:** `onion-architecture`
- **Risk:** high — business-critical review flow shared with `/review` and MCP; concurrency
- **Acceptance (typed):**
  - [T8.A1] cmd: typecheck server
  - [T8.A2] test: `server/test/multi-agent-executor.test.ts` :: "AC-9"
  - [T8.A3] test: `server/test/multi-agent-executor.test.ts` :: "AC-75"
  - [T8.A4] test: `server/test/multi-agent-executor.test.ts` :: "AC-77"
  - [T8.A5] test: `server/test/multi-agent-executor.test.ts` :: "AC-124"
  - [T8.A6] test: `server/test/review-compat.it.test.ts` :: "AC-114"
  - [T8.A7] test: `server/test/review-compat.it.test.ts` :: "AC-110"
  - [T8.A9] test: `mcp/test/review-compat.test.ts` :: "AC-110"
  - [T8.A10] file: `mcp/test/fixtures/review-start.json` exists
  - [T8.A8] semantic: an executor call without options performs the same calls in the same order as before this feature (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-executor.test.ts test/run-executor-queue-internal.test.ts test/run-executor-skills.test.ts` in `server`; `npm test` in `mcp` (AC-110, existing 13 files stay green).

### T9 — Multi-agent store: atomic creation, idempotency lookup, guarded finalize
- **Track:** backend · **Wave:** 2 · **Depends on:** T2
- **Goal:** Drizzle implementation of `MultiAgentRunStore` with the parent + children insert in one transaction.
- **Covers:** AC-2, AC-6, AC-68, AC-70, AC-71, AC-82, AC-116
- **Files owned:** modify: `server/src/modules/multi-agent/repository.ts` · unit tests (free): none
- **Read-only context:** `server/src/modules/reviews/repository/run.repo.ts:117-140` (child column shape), `server/src/modules/skills/helpers.ts` (`isUniqueViolation`), `server/src/modules/onboarding/repository.ts` (`claim`, `mapWith`), `server/src/db/client.ts:5-12`
- **Steps:** 1. `createWithChildren`: `db.transaction` inserts the parent (`status 'running'`, `agent_count`, `concurrency_limit`, key, hash) and one `agent_runs` row per agent with the `createAgentRun` columns + `multi_agent_run_id` (D2), returns ids in request order; a 23505 found on the error cause chain is rethrown as `UniqueLaunchConflict`; any other error propagates (rollback, AC-68). 2. `finalize` / `markRecovered`: single `UPDATE … WHERE id = ? AND status = 'running' RETURNING id` (AC-82). 3. Lookups are workspace-scoped; `listForPull` orders by `ran_at` desc; `listRunning` is process-wide (boot recovery).
- **Insights to read:** `server/INSIGHTS.md` › "Detect unique violations through the Drizzle error cause chain"; › "Drizzle: decode `now()` with mapWith; setWhere reads the existing row"; › "Cross-module atomic writes: build tx-bound repositories through the container" — why D2 keeps the transaction in this repository.
- **Skills:** `onion-architecture`, `postgresql-table-design`
- **Risk:** high — repository (security-critical glob), atomicity and duplicate-launch guard
- **Acceptance (typed):**
  - [T9.A1] cmd: typecheck server
  - [T9.A2] test: `server/test/multi-agent-run.it.test.ts` :: "AC-2"
  - [T9.A3] test: `server/test/multi-agent-run.it.test.ts` :: "AC-68"
  - [T9.A4] test: `server/test/multi-agent-lifecycle.it.test.ts` :: "AC-82"
  - [T9.A5] grep: `transaction\(` in `server/src/modules/multi-agent/repository.ts` expect >=1
- **Verify (local, targeted):** `pnpm typecheck` in `server`.

### T10 — Launch: validation, idempotency, commit-then-start
- **Track:** backend · **Wave:** 3 · **Depends on:** T7, T9
- **Goal:** `MultiAgentRunService.launch` per AC-1…AC-6, AC-68–AC-73, AC-98, AC-116, NFR-10.
- **Covers:** AC-1, AC-3, AC-4, AC-5, AC-6, AC-69, AC-70, AC-71, AC-73, AC-98, AC-115, AC-116
- **Files owned:** modify: `server/src/modules/multi-agent/service.ts`, `server/src/modules/multi-agent/domain/lifecycle.ts` · unit tests (free): `server/test/multi-agent-lifecycle-domain.test.ts`
- **Read-only context:** `server/src/modules/reviews/service.ts:46-57,108-143`, `server/src/platform/errors.ts:7-29`, `server/src/modules/agents/repository.ts:58,120`
- **Steps:** 1. Unit tests first for `requestHash` (sha256 of PR id + ids in order) and `isValidIdempotencyKey` (1–128 of `[A-Za-z0-9_-]`). 2. Order inside `launch`: validate key when present (else `AppError('invalid_idempotency_key', …, 400)`) → `MultiAgentRunRequest.safeParse(body)` (else `AppError('invalid_multi_agent_request', …, 400)`) → `reviews.pullSummary` (null → `NotFoundError`) → when a key is present `store.findByIdempotencyKey`: same hash → return `get(...)` (any status, AC-70), different → `AppError('idempotency_key_reused', …, 422)` → `agents.list(workspaceId)`; any id missing → `AppError('agent_not_found', …, 404)`; disabled agents allowed (AC-98) → `store.findRunningForPull` → `AppError('multi_agent_run_in_progress', …, 409, { multi_agent_run_id })` → `store.createWithChildren`; on `UniqueLaunchConflict` apply D7 (key lookup, then running lookup). 3. After the create promise resolves (transaction committed, AC-69/AC-115), start `void this.runInBackground(...)` — `reviews.executeLinkedRuns` with `perRunLimit = limits.perRun` and the agent rows in request order — and return `get(...)` with columns `queued|running`. Background: catch → `reviews.failRunningLinkedRuns` (AC-17) → `finalize` (T11). 4. Start log line: ids, agent count, L, G only (NFR-5).
- **Insights to read:** `server/INSIGHTS.md` › "A min(1) on a body path makes Zod answer 422 before the service can answer 400" — D1; › "Use a bare AppError for 400; ValidationError is 422".
- **Skills:** `onion-architecture`, `security`, `zod`
- **Risk:** high — untrusted input, idempotency, spend (launch of up to 8 LLM runs)
- **Acceptance (typed):**
  - [T10.A1] cmd: typecheck server
  - [T10.A2] test: `server/test/multi-agent-run.it.test.ts` :: "AC-1"
  - [T10.A3] test: `server/test/multi-agent-run.it.test.ts` :: "AC-6"
  - [T10.A4] test: `server/test/multi-agent-run.it.test.ts` :: "AC-70"
  - [T10.A5] test: `server/test/multi-agent-service.test.ts` :: "AC-69"
  - [T10.A6] test: `server/test/multi-agent-service.test.ts` :: "AC-115"
  - [T10.A7] grep: `from '\.\./reviews/repository` in `server/src/modules/multi-agent/service.ts` expect 0
  - [T10.A9] grep: `from '\.\./reviews` in `server/src/modules/multi-agent/service.ts` expect 0
  - [T10.A10] grep: `new ReviewService` in `server/src/modules/multi-agent` expect 1 (only `wiring.ts`; the service sees `LinkedReviewRuns` only)
  - [T10.A8] semantic: no network/LLM call and no `executeLinkedRuns` call happens before `createWithChildren` resolves (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-service.test.ts test/multi-agent-lifecycle-domain.test.ts` in `server`.

### T11 — Lifecycle and reads: finalize, crash path, boot recovery, run view, summaries
- **Track:** backend · **Wave:** 4 · **Depends on:** T6, T8, T10
- **Goal:** aggregate status, timing and truthful cost; build `MultiAgentRun` and `MultiAgentRunSummary` from linked runs.
- **Covers:** AC-16, AC-17, AC-18, AC-19, AC-20, AC-21, AC-35, AC-86, AC-87, AC-105, AC-120, AC-126, AC-127, AC-128, AC-129
- **Files owned:** modify: `server/src/modules/multi-agent/service.ts`, `server/src/modules/multi-agent/domain/lifecycle.ts` · unit tests (free): `server/test/multi-agent-lifecycle-domain.test.ts`
- **Read-only context:** `server/src/modules/_shared/redact.ts:56-61`, spec §Data model and AC-16…AC-21, AC-86, AC-126…AC-129
- **Steps:** 1. Domain first (tests in the free file): `finalStatus` (AC-126), `costSummary` (AC-86, AC-128), `columnStatus` (AC-120), `elapsedMs` (AC-129). 2. `finalize(id)`: read linked statuses via `reviews.linkedRuns`; when all are terminal → `store.finalize(id, finalStatus, now())` (idempotent); log the finalization line (status, elapsed_ms, counts per status, `recovered: false`). 3. `recoverOnBoot()`: for every `store.listRunning()` row → `store.markRecovered(id, finalStatus(statuses), now())`, `completed_at` untouched (AC-18, AC-127); log with `recovered: true`. 4. `get(workspaceId, id)`: `store.getById` (null → `NotFoundError`, AC-21) + `reviews.linkedRuns` + `reviews.pullSummary` → columns in request order (= linked row creation order) with `agent_name` = trace snapshot ?? current name ?? null (AC-87), `error` through `redactText(...).text` (AC-105), findings untouched (AC-35); groups via `groupFindings`; limits from the row + `limits.global`. 5. `listForPull`: PR check (404) + summaries newest first (AC-20).
- **Insights to read:** `server/INSIGHTS.md` › "Read run cost from agent_runs.cost_usd, never re-price".
- **Skills:** `onion-architecture`
- **Risk:** high — boot recovery and truthful cost reporting (L2, L3)
- **Acceptance (typed):**
  - [T11.A1] cmd: typecheck server
  - [T11.A2] test: `server/test/multi-agent-service.test.ts` :: "AC-126"
  - [T11.A3] test: `server/test/multi-agent-service.test.ts` :: "AC-17"
  - [T11.A4] test: `server/test/multi-agent-lifecycle.it.test.ts` :: "AC-127"
  - [T11.A5] test: `server/test/multi-agent-run.it.test.ts` :: "AC-128"
  - [T11.A6] test: `server/test/multi-agent-run.it.test.ts` :: "AC-87"
  - [T11.A7] grep: `NOT_IMPLEMENTED` in `server/src/modules/multi-agent/**` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-service.test.ts test/multi-agent-lifecycle-domain.test.ts` in `server`.

### T12 — Run estimates from comparable history
- **Track:** backend · **Wave:** 3 · **Depends on:** T7
- **Goal:** `MultiAgentRunService.estimates` per the spec's estimation strategy.
- **Covers:** AC-22, AC-23, AC-95
- **Files owned:** modify: `server/src/modules/multi-agent/domain/estimates.ts`, `server/src/modules/multi-agent/service.ts` (estimates method only) · unit tests (free): `server/test/multi-agent-estimates-domain.test.ts`
- **Read-only context:** spec §"Estimation strategy"; `server/src/modules/agents/repository.ts:58`
- **Steps:** 1. Unit test then `summarizeHistory`: separate sample sizes for non-null durations and costs; mean or `null` when the size is 0 (never 0). 2. In `service.ts` `estimates(workspaceId)` (the method body only; T11 owns the rest of the file and this task runs first in the single-agent order): for each `agents.list` row, `reviews.runHistory(workspaceId, { id, provider, model }, ESTIMATE_WINDOW)` → `summarizeHistory`; return limits + `window: 10`.
- **Insights to read:** —
- **Skills:** `onion-architecture`
- **Risk:** normal — read-only aggregation
- **Acceptance (typed):**
  - [T12.A1] cmd: typecheck server
  - [T12.A2] test: `server/test/multi-agent-estimates.it.test.ts` :: "AC-22"
  - [T12.A3] test: `server/test/multi-agent-estimates.it.test.ts` :: "AC-23"
  - [T12.A4] test: `server/test/multi-agent-estimates.it.test.ts` :: "AC-95"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-estimates-domain.test.ts` in `server`.

### T13 — Routes, wiring and boot recovery
- **Track:** backend · **Wave:** 5 · **Depends on:** T4, T10, T11, T12
- **Goal:** expose the four routes with workspace scoping and the launch rate limit, and run recovery after the stale-run reaper.
- **Covers:** AC-7, AC-72, AC-18, AC-21
- **Files owned:** modify: `server/src/modules/multi-agent/routes.ts`, `server/src/modules/multi-agent/wiring.ts`, `server/src/app.ts` · unit tests (free): `server/test/multi-agent-perf.it.test.ts` (skips unless `PERF=1`; NFR-2 POST p95 ≤ 500 ms, GET p95 ≤ 300 ms)
- **Read-only context:** `server/src/modules/reviews/routes.ts:19-44`, `server/src/modules/_shared/context.ts`, `server/src/modules/_shared/schemas.ts` (`IdParams`), `server/src/app.ts:73-104`, `server/src/modules/onboarding/wiring.ts`
- **Steps:** 1. `wiring.ts`: build `DrizzleMultiAgentRunStore(container.db)`, `new ReviewService(container)` as `LinkedReviewRuns`, `container.agentsRepo` as `AgentDirectory`, limits from config, `now: () => new Date()`. 2. `routes.ts`: `POST /pulls/:id/multi-agent-run` with `params: IdParams`, no body schema (D1), `config.rateLimit { max: 10, timeWindow: '1 minute' }`, reads `req.headers['idempotency-key']` (array → first value) and calls `service.launch(workspaceId, req.params.id, req.body, key, req.log)`; the three GET routes with `getContext` + `IdParams`. 3. `app.ts`: right after the existing stale-run reaper block, `await createMultiAgentRunService(container).recoverOnBoot()` in its own try/catch with an info log (AC-18 order).
- **Insights to read:** `server/INSIGHTS.md` › "Put `createXService(container)` in routes.ts or wiring.ts, not service.ts"; › "[REVIEW NEEDED] Integration lane fails on an unhandled rejection after teardown" — background execution must settle before app close in tests.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — new public routes over untrusted input; boot path
- **Acceptance (typed):**
  - [T13.A1] cmd: typecheck server
  - [T13.A2] test: `server/test/multi-agent-run.it.test.ts` :: "AC-7"
  - [T13.A3] test: `server/test/multi-agent-run.it.test.ts` :: "AC-72"
  - [T13.A4] test: `server/test/multi-agent-run.it.test.ts` :: "AC-21"
  - [T13.A5] test: `server/test/multi-agent-lifecycle.it.test.ts` :: "AC-18"
  - [T13.A6] grep: `rateLimit: \{ max: 10` in `server/src/modules/multi-agent/routes.ts` expect =1
  - [T13.A7] cmd: integration server
  - [T13.A8] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/multi-agent-run.it.test.ts test/multi-agent-lifecycle.it.test.ts` in `server` (Docker).

### T14 — Client data layer: api headers, keys, hooks, estimate and mode helpers
- **Track:** ui · **Wave:** 1 · **Depends on:** T3
- **Goal:** hooks and pure helpers the pages use; idempotent launch flow.
- **Covers:** AC-24, AC-133, AC-62, AC-102, AC-170, AC-74
- **Files owned:** modify: `client/src/lib/api.ts`, `client/src/lib/hooks/keys.ts`, `client/src/lib/format.ts`, `client/src/lib/hooks/multi-agent.ts`, `client/src/lib/multi-agent.ts` · unit tests (free): none
- **Read-only context:** `client/src/lib/api.ts:1-74`, `client/src/lib/hooks/reviews.ts:29-162`, `client/src/lib/hooks/keys.ts:31-67`, `client/src/lib/hooks/agents.ts:15`, `client/src/lib/format.ts:7-35`, `client/src/lib/hooks/brief.test.ts` (polling test pattern)
- **Steps:** 1. `api.post` gains the optional `init` with headers merged into `apiFetch`. 2. Keys per §Interfaces. 3. `estimateTotals`: cost = sum of known `avg_cost_usd` with status; duration = makespan on min(L, G) slots assigning each selected agent (selection order) to the earliest-free slot, only when all are known, else `null` + `partial|unknown`. `runMode`, `launchErrorKey` (409 → inProgress, 400 → invalid, 404 → notFound, 422 → keyReused, 429 → rateLimited, non-`ApiError` → network), `parseView`. `formatDurationMs` in `format.ts`. 4. Hooks: `useMultiAgentRun` uses `refetchInterval: (q) => q.state.data?.status === 'running' ? 4000 : false` and keeps last data on error (AC-62, AC-102, AC-170); `useMultiAgentLaunch` keeps the key in a ref: new `crypto.randomUUID()` per `launch`, the same key on `retry` (AC-74); mutation `meta: { inlineError: true }`; on 200 `router.push('/repos/'+repoId+'/multi-agent?pr='+prId+'&run='+id)`; on 409 toast `runs.errors.inProgress` and push with `details.multi_agent_run_id`; other errors toast the mapped key, 404 also invalidates `queryKeys.agents()`; `useMultiAgentFindingAction` patches the cached `MultiAgentRun` with the returned finding (AC-104 support).
- **Insights to read:** `client/INSIGHTS.md` › "TanStack Query results reach React via a real setTimeout(0)"; › "Per-query retry overrides on hooks"; › "Don't toast mutation errors in components" (+ its update); › "Awaiting mutateAsync in a click handler without catch"; › "Value import from @devdigest/shared breaks the Next build".
- **Skills:** `frontend-architecture`
- **Risk:** normal — client data layer; idempotency correctness on retry
- **Acceptance (typed):**
  - [T14.A1] cmd: typecheck client
  - [T14.A2] test: `client/src/lib/multi-agent.test.ts` :: "AC-24"
  - [T14.A3] test: `client/src/lib/multi-agent.test.ts` :: "AC-133"
  - [T14.A4] test: `client/src/lib/hooks/multi-agent.test.ts` :: "AC-62"
  - [T14.A5] test: `client/src/lib/hooks/multi-agent.test.ts` :: "AC-102"
  - [T14.A6] test: `client/src/lib/hooks/multi-agent.test.ts` :: "AC-170"
  - [T14.A7] grep: `import \{[^}]*\} from "@devdigest/shared"` in `client/src/lib/hooks/multi-agent.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/lib/multi-agent.test.ts src/lib/hooks/multi-agent.test.ts` in `client`.

### T15 — PR-page agent picker replacing RunReviewDropdown
- **Track:** ui · **Wave:** 2 · **Depends on:** T14
- **Goal:** multi-select picker with estimates and one-click launch in the PR header.
- **Covers:** AC-26, AC-38, AC-39, AC-40, AC-41, AC-42, AC-43, AC-44, AC-74, AC-96, AC-97, AC-136, AC-145, AC-146, AC-147, AC-148, AC-149, AC-150, AC-154, AC-172
- **Files owned:** modify: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.tsx`, `client/src/app/repos/[repoId]/pulls/[number]/_components/PrDetailHeader/PrDetailHeader.tsx` · create: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/styles.ts`, `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/constants.ts` · unit tests (free): none
- **Read-only context:** `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.tsx:1-101`, `client/src/app/repos/[repoId]/pulls/[number]/_components/PrDetailHeader/PrDetailHeader.tsx:1-110`, `client/src/vendor/ui/README.md` (Dropdown, Checkbox), `client/messages/en/prReview.json:40-47`
- **Steps:** 1. Picker: trigger button + popover listing every agent (`useAgents`) with vendor/ui `Checkbox`; preselect enabled agents on open; disabled agents unchecked with `runs.picker.disabled` hint; per-agent `≈ {duration}` from `useRunEstimates` or `runs.estimate.noData`, each estimate with the `runs.estimate.scope` tooltip; Clear; "Configure agents…" (`prReview.runReview.configureAgents`) → `router.push('/agents')`; merged/closed warning `prReview.runReview.mergedWarning` (+ `mergedTooltip`) still allowing a run; run button `runs.picker.run` with N, disabled when N = 0 or N > 8 or while pending (loading state), independent of estimate errors. 2. Launch through `useMultiAgentLaunch(repoId)` with `useParams()` repoId; checked ids in list order; Retry action after a network failure. 3. `PrDetailHeader`: render `AgentPicker` where `RunReviewDropdown` was (same props; `onRunStart` before, `onRunsStarted` after a 200). Do not delete `RunReviewDropdown` here (T21).
- **Insights to read:** `client/INSIGHTS.md` › "@testing-library/user-event is not installed in client"; › "Match the design mock's interaction, not only its layout"; › "Status colour tokens are --ok / --warn / --crit".
- **Skills:** `frontend-architecture`
- **Risk:** normal — replaces the only run trigger on the PR page (AC-38)
- **Acceptance (typed):**
  - [T15.A1] cmd: typecheck client
  - [T15.A2] test: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` :: "AC-42"
  - [T15.A3] test: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` :: "AC-74"
  - [T15.A4] test: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` :: "AC-97"
  - [T15.A5] test: `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` :: "AC-172"
  - [T15.A6] grep: `RunReviewDropdown` in `client/src/app/repos/*/pulls/*/_components/PrDetailHeader/PrDetailHeader.tsx` expect 0
  - [T15.A7] grep: `AgentPicker` in `client/src/app/repos/*/pulls/*/_components/PrDetailHeader/PrDetailHeader.tsx` expect >=1
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker"` in `client`.

### T16 — Configure run page
- **Track:** ui · **Wave:** 2 · **Depends on:** T14
- **Goal:** `/repos/:repoId/multi-agent/new` with PR select, agent cards, totals and launch.
- **Covers:** AC-25, AC-26, AC-43, AC-45, AC-46, AC-47, AC-48, AC-49, AC-50, AC-96, AC-100, AC-101, AC-134, AC-135, AC-136, AC-148, AC-151, AC-152, AC-153, AC-154
- **Files owned:** modify: `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.tsx` · create: `client/src/app/repos/[repoId]/multi-agent/new/page.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/styles.ts` · unit tests (free): none
- **Read-only context:** `client/src/app/repos/[repoId]/context/page.tsx` (server shell + `generateMetadata`), `client/src/lib/hooks/core.ts:105` (`usePulls`), spec AC-45…AC-50, AC-25, AC-134, AC-135
- **Steps:** 1. `page.tsx`: server shell, title `meta.multiAgentNew`, renders `ConfigureRunView`. 2. View: PR select from `usePulls(repoId)`, preselected from `pr` only when it is in that list; no PR → `runs.page.pickPrFirst` empty state + disabled run; agent cards (checkbox, name, `description`, `≈ duration · ≈ cost` or `runs.estimate.noData`, each with the scope tooltip) + Select all; no agents → `runs.page.noAgents` with CTA to `/agents`; button + total estimate (`costPartial` with counts, `durationUnknown`, `noData`) + `runMode` text; loading and `runs.errors.loadFailed` + Retry per area; run button enabled per AC-151/AC-152 even when estimates failed; launch through `useMultiAgentLaunch`.
- **Insights to read:** `client/INSIGHTS.md` › "page.tsx is a server shell; the screen is a client *View"; › "A plain-object route in mockFetch cannot fail".
- **Skills:** `frontend-architecture`, `security`
- **Risk:** normal — new page; untrusted `pr` query value only used after list membership check
- **Acceptance (typed):**
  - [T16.A1] cmd: typecheck client
  - [T16.A2] test: `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.test.tsx` :: "AC-45"
  - [T16.A3] test: `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.test.tsx` :: "AC-134"
  - [T16.A4] test: `client/src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView/ConfigureRunView.test.tsx` :: "AC-151"
  - [T16.A5] file: `client/src/app/repos/[repoId]/multi-agent/new/page.tsx` exists
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/multi-agent/_components/ConfigureRunView"` in `client`.

### T17 — Columns view with live lines
- **Track:** ui · **Wave:** 2 · **Depends on:** T14
- **Goal:** one column per `run_id` with header, findings, footer and a live SSE line while queued/running.
- **Covers:** AC-55, AC-56, AC-63, AC-103, AC-162, AC-163
- **Files owned:** modify: `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.tsx` · create: `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/styles.ts` · unit tests (free): none
- **Read-only context:** `client/src/lib/hooks/reviews.ts:164-217` (`useRunEvents`), `client/src/lib/format.ts:7-35`, `client/src/app/repos/[repoId]/pulls/[number]/_components/RunStatus/RunStatus.tsx`
- **Steps:** 1. Column header: label (`agent_name` or `runs.column.deletedAgent`), generic icon, text status badge (never colour only), `formatDurationMs`/`NO_VALUE`, `formatUsd`/`NO_VALUE`, score ring or `NO_VALUE`. 2. Findings list (severity, title with full-value `title` attribute, `file:start_line`) + footer View trace + `runs.column.findingsCount`; horizontal scroll beyond 4 columns (EC-19). 3. Failed/cancelled: redacted `error` or `runs.column.failedNoReason`, no score. 4. Live line: `useRunEvents(status is queued|running ? [run_id] : [])` (an empty list closes the stream, AC-103); show the `msg` of the highest `seq` (dedup by seq, AC-64 support).
- **Insights to read:** `client/INSIGHTS.md` › "Status colour tokens are --ok / --warn / --crit"; › "SeverityBadge compact drops the severity word".
- **Skills:** `frontend-architecture`
- **Risk:** normal — renders untrusted LLM text (text nodes only)
- **Acceptance (typed):**
  - [T17.A1] cmd: typecheck client
  - [T17.A2] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.test.tsx` :: "AC-63"
  - [T17.A3] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.test.tsx` :: "AC-103"
  - [T17.A4] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentColumns/AgentColumns.test.tsx` :: "AC-162"
  - [T17.A5] grep: `dangerouslySetInnerHTML` in `client/src/app/repos/*/multi-agent/**` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/multi-agent/_components/AgentColumns"` in `client`.

### T18 — Tabs + detail view with finding actions
- **Track:** ui · **Wave:** 2 · **Depends on:** T14
- **Goal:** one tab per `run_id`, summary card, expandable findings with Accept/Dismiss and disabled Learn / Turn into eval case.
- **Covers:** AC-57, AC-58, AC-59, AC-60, AC-164, AC-165, AC-168
- **Files owned:** modify: `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.tsx` · create: `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/styles.ts` · unit tests (free): none
- **Read-only context:** `client/src/vendor/ui/README.md` (Tabs), spec AC-57…AC-60, AC-164, AC-165, AC-168
- **Steps:** 1. vendor/ui `Tabs` (`role="tablist"`, arrow keys) with score per tab; summary card (score, summary, duration, cost, View trace). 2. Expanded finding: severity, category, `file:start_line-end_line`, `Math.round(confidence*100)%`, rationale, suggested fix only when non-null, Accept/Dismiss via `useMultiAgentFindingAction` with the original id. 3. Learn / Turn into eval case: `aria-disabled="true"` (stays focusable), click handler does nothing, tooltip text linked by `aria-describedby` (`runs.actions.learnSoon`, `evalSoon`). 4. No Reply to author button.
- **Insights to read:** `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" — render rationale/suggestion through the same safe path as the PR findings UI.
- **Skills:** `frontend-architecture`
- **Risk:** normal — finding actions write state
- **Acceptance (typed):**
  - [T18.A1] cmd: typecheck client
  - [T18.A2] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.test.tsx` :: "AC-58"
  - [T18.A3] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.test.tsx` :: "AC-59"
  - [T18.A4] test: `client/src/app/repos/[repoId]/multi-agent/_components/AgentTabs/AgentTabs.test.tsx` :: "AC-168"
  - [T18.A5] grep: `replyToAuthor` in `client/src/app/repos/*/multi-agent/_components/AgentTabs/AgentTabs.tsx` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/multi-agent/_components/AgentTabs"` in `client`.

### T19 — "Where agents disagree" block
- **Track:** ui · **Wave:** 2 · **Depends on:** T14
- **Goal:** render conflict and coverage-gap groups with take states, reasons, expanders and the conflicts toggle.
- **Covers:** AC-32, AC-33, AC-34, AC-93, AC-94, AC-108, AC-169
- **Files owned:** modify: `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.tsx` · create: `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/styles.ts` · unit tests (free): none
- **Read-only context:** spec grouping items 11–13, AC-32…AC-34, AC-93, AC-94, AC-108
- **Steps:** 1. Fewer than 2 `done` columns → `runs.conflicts.needTwo`, no groups. 2. Toggle (vendor/ui `Toggle`, keyboard operable) off → `conflict` then `coverage_gap` groups in server order; on → `conflict` only; empty → `runs.conflicts.empty` / `emptyConflicts`. 3. Per take: state label keys (`flagged`, `didNotFlag`, `pending`, `failed`, `cancelled`), representative severity, expander listing every finding of that take (title, `file:start_line-end_line`, severity) resolved by id from the run's columns; reasons via `runs.conflicts.reason.*`. 4. `ungrouped_finding_ids` non-empty → `runs.conflicts.ungrouped` with the count.
- **Insights to read:** `client/INSIGHTS.md` › "Iterate severity levels from the contract, not from SEV".
- **Skills:** `frontend-architecture`
- **Risk:** low — read-only rendering of server-computed groups
- **Acceptance (typed):**
  - [T19.A1] cmd: typecheck client
  - [T19.A2] test: `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.test.tsx` :: "AC-32"
  - [T19.A3] test: `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.test.tsx` :: "AC-169"
  - [T19.A4] test: `client/src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock/DisagreementBlock.test.tsx` :: "AC-94"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/multi-agent/_components/DisagreementBlock"` in `client`.

### T20 — Results page shell: URL state, header, run selector, polling
- **Track:** ui · **Wave:** 3 · **Depends on:** T17, T18, T19
- **Goal:** `/repos/:repoId/multi-agent` composing header, selector, view toggle, Columns/Tabs, disagreement block and the trace drawer.
- **Covers:** AC-51, AC-52, AC-53, AC-54, AC-61, AC-64, AC-65, AC-99, AC-100, AC-101, AC-104, AC-137, AC-153, AC-155, AC-156, AC-157, AC-158, AC-159, AC-160, AC-161, AC-166, AC-167
- **Files owned:** modify: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.tsx` · create: `client/src/app/repos/[repoId]/multi-agent/page.tsx`, `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/styles.ts`, `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/helpers.ts` · unit tests (free): `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/helpers.test.ts`
- **Read-only context:** `client/src/app/repos/[repoId]/pulls/[number]/_components/PrDetailView/PrDetailView.tsx:19,230-245` (drawer usage), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer/RunTraceDrawer.tsx:19-36`, `client/src/lib/hooks/core.ts:105`
- **Steps:** 1. `page.tsx`: server shell, title `meta.multiAgent`. 2. `helpers.ts` (+ free unit test): resolve the screen state from `pr`, `run`, the repo's pulls, the PR's run list and the loaded run → `noPr` (`noRun.bodySelect` + CTA), `noRun` (CTA to `new?pr=`), `notFound` (run of another PR or PR not in repo — no run data rendered), `show(runId)` (explicit `run`, else newest of the list). 3. Header: PR number + title, Configure run button, agent count, `runMode` text, elapsed (`formatDurationMs`) or `runs.page.running` / `runs.page.recovered`, cost by `cost_status` with the `runs.page.costScope` tooltip, no `≈`. 4. Run selector from `usePrMultiAgentRuns` → `router.replace` with the new `run`. 5. Columns/Tabs toggle with `aria-pressed`, stored in `view` (`parseView`), switching renders from cache only. 6. Polling via `useMultiAgentRun`; per-area loading and `runs.errors.loadFailed` + Retry. 7. View trace from either view opens `RunTraceDrawer` (cross-route import through the `RunTraceDrawer/index.ts` barrel, D4) for that `run_id`.
- **Insights to read:** `client/INSIGHTS.md` › "A view toggle must show the order actually rendered, not the stored preference"; › "A dialog opened by a URL flag must clear the flag when it shows nothing".
- **Skills:** `frontend-architecture`, `security`
- **Risk:** normal — untrusted query params; must never render a foreign run (AC-99)
- **Acceptance (typed):**
  - [T20.A1] cmd: typecheck client
  - [T20.A2] test: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.test.tsx` :: "AC-99"
  - [T20.A3] test: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.test.tsx` :: "AC-52"
  - [T20.A4] test: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.test.tsx` :: "AC-161"
  - [T20.A5] test: `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.test.tsx` :: "AC-104"
  - [T20.A7] grep: `RunTraceDrawer/RunTraceDrawer'|RunTraceDrawer/RunTraceDrawer"` in `client/src/app/repos/[repoId]/multi-agent/_components/MultiAgentView/MultiAgentView.tsx` expect 0
  - [T20.A6] file: `client/src/app/repos/[repoId]/multi-agent/page.tsx` exists
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/multi-agent"` in `client`.

### T21 — NAV item and RunReviewDropdown cleanup
- **Track:** ui · **Wave:** 4 · **Depends on:** T15, T20
- **Goal:** add the "Multi-Agent Review" NAV item and remove the old dropdown, its test, unused keys and the dead `useRunReview`.
- **Covers:** AC-66, AC-106, AC-173
- **Files owned:** modify: `client/src/vendor/ui/nav.ts`, `client/messages/en/prReview.json`, `client/src/lib/hooks/reviews.ts`, `client/src/app/repos/[repoId]/pulls/[number]/_components/PrDetailView/PrDetailView.tsx` (comment only), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.tsx` (delete), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.test.tsx` (delete), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/constants.ts` (delete), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/index.ts` (delete), `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/styles.ts` (delete) · unit tests (free): none
- **Read-only context:** `client/src/vendor/ui/nav.ts:21-44`, `client/src/components/app-shell/helpers.ts:33-45`, `client/messages/en/shell.json:17-26`, `client/messages/en/prReview.json:40-47`
- **Steps:** 1. NAV: add `{ key: "multi-agent", label: "Multi-Agent Review", icon: <an existing IconName, e.g. the one used for agents>, href: "/repos/:repoId/multi-agent" }` to WORKSPACE (key matches `activeKeyFor` and `shell.json nav.multi-agent`). 2. Delete the `RunReviewDropdown` folder; remove `prReview.runReview.runAll`, `running`, `runReview` (keep `configureAgents`, `mergedWarning`, `mergedTooltip`, which the picker uses). 3. Remove `useRunReview` and `RunReviewInput` from `reviews.ts` (no caller left; Grep `useRunReview` first); reword the `useRunEvents` doc comment and `PrDetailView.tsx:3` so no `RunReviewDropdown` text remains. 4. Check NFR-9: `server/package.json` and `client/package.json` dependency sections unchanged.
- **Insights to read:** `client/INSIGHTS.md` › "Keep shared src/components free of their own i18n namespace".
- **Skills:** `frontend-architecture`
- **Risk:** low — deletion of a component with one consumer (G1)
- **Acceptance (typed):**
  - [T21.A1] cmd: typecheck client
  - [T21.A2] file: `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.tsx` absent
  - [T21.A3] grep: `RunReviewDropdown|useRunReview` in `client/src/**` expect 0
  - [T21.A4] grep: `"multi-agent"` in `client/src/vendor/ui/nav.ts` expect =1
  - [T21.A5] test: `client/src/components/app-shell/helpers.multi-agent.test.ts` :: "AC-66"
  - [T21.A6] test: `client/src/test/multi-agent-cleanup.test.ts` :: "AC-106"
  - [T21.A7] test: `client/src/test/multi-agent-cleanup.test.ts` :: "AC-173"
  - [T21.A8] cmd: unit client
  - [T21.A9] semantic: no runtime dependency was added to `server/package.json` or `client/package.json` (NFR-9) (risk: normal)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/components/app-shell src/test/multi-agent-cleanup.test.ts` in `client`.

### T22 — e2e launch flow and credential guard (AC-42, blocker B1)
- **Track:** ui · **Wave:** 5 · **Depends on:** T13, T15, T20, T21
- **Goal:** one deterministic agent-browser flow that proves PR page → picker → launch → results URL, plus a fail-closed guard that makes a paid LLM call impossible during the hermetic run.
- **Covers:** AC-42
- **Files owned:** create: `e2e/flows/09-multi-agent-launch.flow.json` · modify: `scripts/e2e.sh` (guard only) · unit tests (free): none
- **Read-only context:** `e2e/README.md` (How a flow works), `e2e/flows/08-blast-radius.flow.json`, `e2e/AGENTS.md`, `scripts/e2e.sh:125-150`, `server/src/modules/settings/routes.ts:33-48` (`GET /settings/secrets-status`), `server/src/modules/settings/constants.ts` (`SECRET_KEY_BY_PROVIDER`), `.github/workflows/e2e-web.yml`, final accessible names of T15/T20
- **Steps:**
  1. **Guard (`scripts/e2e.sh`)**, a function called right after "API healthy" and before the web server and the runner start. It asks the running API, which is the one place that resolves every credential source the process really uses (stored `~/.devdigest/secrets.json`, `process.env`, and `server/.env` loaded by `dotenv/config`): `curl -fsS --max-time 10 "http://localhost:${API_PORT}/settings/secrets-status"`. It aborts (exit 1, message naming only provider NAMES, never a value) when ANY of `openai`, `anthropic`, `openrouter` is `true`, AND when the call fails, times out, is non-200 or the body is not the expected JSON object with those three boolean keys (fail closed: "cannot prove safety" = abort). It never reads, prints, edits, renames or deletes `secrets.json`, adds no env var, and changes no server code.
  2. The abort happens before any flow, so there is no silent skip: a skipped AC-42 shows as a failed `e2e:hermetic` run. Flows 01–08 are unchanged and run exactly as before on a key-free machine (CI, clean hermetic).
  3. Flow `09-multi-agent-launch.flow.json` (filename order puts it after the read-only flows; it creates a multi-agent run in the throw-away DB): open `{BASE}/` → `wait --url /pulls` → open PR #482 → `wait --url /pulls/482` → open the picker → check two of the three seeded agents (`find role checkbox click --name <agent>`) → click the `Run multi-agent review (2)` button → `wait --url /multi-agent?pr=` → `wait --url run=` → `wait --text` the results header. Locator strings come from the final T15/T20 i18n values; no `chat` command.
  4. AC-42 asserts launch (`200`) and navigation only. Runs ending `failed` for lack of a provider key (CI) are expected and not asserted.
  5. CI: `e2e-web.yml` is key-free by construction (no `secrets.*`, no `*_API_KEY`/`*_TOKEN` in the file, checked today by grep) and is not edited here; acceptance T22.A6 fails if anyone adds one. `npm test` against a self-started stack is outside the guarded path (README already says to use `e2e:hermetic`); the flow description says so.
- **Insights to read:** `e2e/INSIGHTS.md` (grep `flow`, `hermetic`), `server/INSIGHTS.md` (grep `secrets`).
- **Skills:** `security`
- **Risk:** high — wrong guard = paid LLM calls or a hermetic runner that cannot start
- **Acceptance (typed):**
  - [T22.A1] file: `e2e/flows/09-multi-agent-launch.flow.json` exists
  - [T22.A2] grep: `multi-agent\?pr=` in `e2e/flows/09-multi-agent-launch.flow.json` expect >=1
  - [T22.A3] grep: `"chat"` in `e2e/flows/09-multi-agent-launch.flow.json` expect 0
  - [T22.A4] grep: `settings/secrets-status` in `scripts/e2e.sh` expect >=1
  - [T22.A5] grep: `secrets\.json` in `scripts/e2e.sh` expect 0
  - [T22.A6] grep: `secrets\.|_API_KEY|_TOKEN` in `.github/workflows/e2e-web.yml` expect 0
  - [T22.A7] semantic: with a provider key present (for example `ANTHROPIC_API_KEY=x ./scripts/e2e.sh`) the script aborts with exit 1 before any flow runs and prints no credential value; with the status call failing it also aborts; with no key present `npm run e2e:hermetic` passes flows 01–09 and makes no LLM call (risk: high)
- **Verify (local, targeted):** `npm run typecheck` in `e2e`; `bash -n scripts/e2e.sh`; the two runs from T22.A7 (Docker + agent-browser). The central acceptance runner cannot execute e2e, so T22.A7 is verified by the main session and recorded as such.

## AC coverage (every AC-1..AC-173 → task → locked test)
| ACs | Task | Locked test file |
|---|---|---|
| AC-67 | T1 | `server/test/multi-agent-contracts.test.ts` |
| AC-85, AC-111, AC-130, AC-132 | T2 | `multi-agent-migration.it.test.ts`, `multi-agent-integrity.it.test.ts` |
| AC-15, AC-79, AC-121, AC-122 | T4 | `multi-agent-config.test.ts` |
| AC-105, AC-107, AC-171 | T5 (AC-105 also T11) | `run-error-redaction.test.ts`, `multi-agent-run.it.test.ts` |
| AC-27–AC-31, AC-37, AC-88–AC-92, AC-112, AC-138–AC-144 | T6 | `multi-agent-grouping.test.ts` |
| AC-36, AC-83, AC-84, AC-109, AC-125, AC-131 | T7 | `multi-agent-integrity.it.test.ts`, `multi-agent-lifecycle.it.test.ts`, `multi-agent-run.it.test.ts` |
| AC-8, AC-9–AC-14, AC-75–AC-78, AC-80, AC-81, AC-110, AC-113, AC-114, AC-117–AC-119, AC-123, AC-124 | T8 | `multi-agent-executor.test.ts`, `review-compat.it.test.ts`, `mcp/test/review-compat.test.ts` (AC-110) |
| AC-2, AC-6, AC-68, AC-70, AC-71, AC-82, AC-116 | T9 (AC-6, AC-70, AC-71, AC-116 also T10) | `multi-agent-run.it.test.ts`, `multi-agent-lifecycle.it.test.ts` |
| AC-1, AC-3, AC-4, AC-5, AC-69, AC-73, AC-98, AC-115 | T10 | `multi-agent-run.it.test.ts`, `multi-agent-service.test.ts` |
| AC-16–AC-21, AC-35, AC-86, AC-87, AC-120, AC-126–AC-129 | T11 (AC-18, AC-21 also T13) | `multi-agent-service.test.ts`, `multi-agent-run.it.test.ts`, `multi-agent-lifecycle.it.test.ts` |
| AC-22, AC-23, AC-95 | T12 | `multi-agent-estimates.it.test.ts` |
| AC-7, AC-72 | T13 | `multi-agent-run.it.test.ts` |
| AC-24, AC-62, AC-74, AC-102, AC-133, AC-170 | T14 (AC-74 also T15) | `client/src/lib/multi-agent.test.ts`, `client/src/lib/hooks/multi-agent.test.ts`, `AgentPicker.test.tsx` |
| AC-26, AC-38–AC-44, AC-96, AC-97, AC-136, AC-145–AC-150, AC-154, AC-172 | T15 (AC-42 also T22) | `AgentPicker.test.tsx` + e2e flow `09-multi-agent-launch` (AC-42) |
| AC-25, AC-45–AC-50, AC-100, AC-101, AC-134, AC-135, AC-148, AC-151–AC-153 (+AC-26, AC-43, AC-96, AC-136, AC-154) | T16 | `ConfigureRunView.test.tsx` |
| AC-55, AC-56, AC-63, AC-103, AC-162, AC-163 | T17 | `AgentColumns.test.tsx` |
| AC-57–AC-60, AC-164, AC-165, AC-168 | T18 | `AgentTabs.test.tsx` |
| AC-32–AC-34, AC-93, AC-94, AC-108, AC-169 | T19 | `DisagreementBlock.test.tsx` |
| AC-51–AC-54, AC-61, AC-64, AC-65, AC-99, AC-104, AC-137, AC-155–AC-161, AC-166, AC-167 (+AC-100, AC-101, AC-153) | T20 | `MultiAgentView.test.tsx` |
| AC-66, AC-106, AC-173 | T21 | `helpers.multi-agent.test.ts`, `multi-agent-cleanup.test.ts` |

Result: 173/173 ACs are in at least one task's `Covers` and in at least one locked test row (AC-42 additionally has the T22 e2e flow). No AC is deferred. A mapping row is only counted as coverage when the test asserts the expected behaviour; `plan-verifier` re-checks this per AC. NFRs: NFR-1/3 (T8, executor test), NFR-2 (free PERF tests T6/T13), NFR-4 (T6, T14), NFR-5 (T8, T10, T11; service test), NFR-6 (T15, T17–T20 + manual pass), NFR-7 (T3, T21), NFR-8 (T8, compat test), NFR-9 (T21 semantic), NFR-10 (T10, service test). Edge cases EC-1…EC-49 map through their covering ACs in the spec table (each EC row lists AC ids; all 49 reference existing ACs, checked on the spec); an EC is covered only through those ACs' asserting tests — there is no separate EC test file.

## Risks
- Executor regression for `/review` and MCP (business-critical) — options-free path kept as is; locked `review-compat.it.test.ts` (AC-8, AC-110, AC-114) + existing executor tests stay green; arch plan review.
- Concurrency bugs (deadlock, starvation, over-admission) — fixed slot order (per-run then process), FIFO `p-queue`, deterministic deferred-promise tests asserting both "never exceeds" and "reaches" the limit.
- Cancel/complete races on linked runs — DB-status check before start, `onlyIfRunning` writes, guarded finalize (`WHERE status='running'`).
- Migration on a non-empty table / old rows blocking launches (EC-48) — backfill before the partial unique index; locked migration test from the state just before the target migration (found by tag).
- Secrets in run errors (L1) — redaction in `RunBus.publish` and the persisted column; locked AC-107/AC-171 tests; the change is visible for standalone runs too (R7, accepted).
- Provider rate limits and spend grow with parallelism (R1, R2) — L/G env caps, 10/min launch limit, 8 agents max, estimates before launch.
- Multi-replica deployment (R3) — unsupported (A1, L3); boot recovery finalizes every running multi-run.
- Duplicated `agent_runs` insert shape (D2) — comment pointing to `createAgentRun`, AC-2 it-test checks columns.
- CORS preflight for `Idempotency-Key` — `@fastify/cors` is registered without `allowedHeaders` (`app.ts:122`), so request headers are reflected; verify once in the browser Follow-up.
- Fairness: slots are FIFO per queue, not fair across runs; an earlier run that keeps G saturated can delay a later one. No deadlock (a per-run task holds one of its L slots while waiting for a G slot, but G slots are only held by running tasks). Accepted limit of the design (A1); states 'queued' honestly in the UI (AC-76).
- Deleting a PR/repo/workspace cascades `multi_agent_runs` and `ON DELETE SET NULL` detaches the children; the 409 guards cover only `DELETE /runs/:id` and `DELETE /reviews/:id` (spec decision, workspace/repo/PR cascade is not blocked).
- Migration number clash with `export-to-ci` (it already has `0018_lame_jackpot.sql` in its worktree) — see T2 step 5; the later merger renumbers and re-runs the migration test.
- e2e launch could make real LLM calls if a provider key is reachable — closed by the fail-closed `scripts/e2e.sh` guard (B1); a hermetic run on a machine that holds a key now aborts before any flow instead of running 01–08 (accepted consequence).
- Unhandled background rejections after `.it` teardown — tests await terminal multi-run status before closing (`server/INSIGHTS.md` "[REVIEW NEEDED] Integration lane fails on an unhandled rejection after teardown").

**Ordering:** contracts → migration → client stubs/strings → RED (lock) → backend foundations (config, redaction, grouping, reviews data) → executor + store → launch, estimates → lifecycle/reads → routes + boot → client data layer → picker, Configure run, Columns, Tabs, block → results shell → NAV + cleanup (AC-106 only after the picker is live).

**Rollback:** revert the client commits first (picker → old dropdown returns with its keys), then the server commits (routes, module, executor options, redaction, config). The 0018 columns and indexes are inert for old code and stay; removing them needs a new forward migration (no down migration). Env vars `MULTI_AGENT_*` become unused. Contracts revert in both copies together (`scripts/check-contracts.sh`).

## Follow-ups
- CORS preflight check for `Idempotency-Key` in the browser (covered by the T22 flow when it reaches the results URL; a failure there is a CORS failure).
- NFR-2 benchmark run with `PERF=1` and machine spec recorded in the PR; NFR-6 manual screen-reader spot check recorded in the PR.
- Docs via `doc-writer`: `server/README.md` §API map (4 routes, the two 409s) and §Environment (`MULTI_AGENT_CONCURRENCY`, `MULTI_AGENT_GLOBAL_CONCURRENCY`); `client/README.md` §UI route map (two pages, NAV item); root `README.md` §Roadmap M7 status.

## Proposed extras (not planned)
- Remove the now-unused `AgentColumnFinding` contract (not named by the spec).
- Record accrued LLM cost of failed/cancelled runs (deferred by L2).
- Move `RunTraceDrawer` to a shared folder once a third consumer appears.

## Open questions / assumptions
- AC-100 precedence — resolved by the approved amendment A-2 (N = 0 no text; N = 1 `singleAgent`; N ≥ 2 and min(L, G) = 1 `sequential`; else `parallel`).
- AC-3/AC-72 400 owned by the service, not a route schema — default assumed: D1.
- AC-110 (mcp test) and AC-42 (e2e) are IN this plan (T8 + locked mcp test; T22); nothing is deferred. See Blockers.
- NAV icon — default assumed: an existing `IconName` (no new icon, D2 of the spec).

## Blockers, assumptions and deferred functionality
- **Unresolved blockers: none.**
- **B1 resolved (user decision A, 2026-12-18):** minimal fail-closed credential guard in `scripts/e2e.sh` (T22); no `SECRETS_PATH`, no server change, `secrets.json` never touched, no value printed. Consequence: a hermetic run on a machine that holds a provider key now aborts before any flow; CI is key-free by construction with a grep acceptance (T22.A6).
- **A-1 and A-2 resolved:** approved and applied to the spec (see Requirements review).
- **Assumption:** the migration file may be numbered `0019_…` if `export-to-ci` merges first; before generating and before the implementation commit re-read `meta/_journal.json`, the snapshots and `git log origin/main -- server/src/db/migrations`; after the parallel branches are integrated, rerun `multi-agent-migration.it.test.ts`. The AC-111 test finds the target by tag, not by number.
- **Assumption:** `GET /settings/secrets-status` answers without extra headers on the local API; if not, T22 adapts the curl and the guard stays fail-closed.
- **Deferred functionality:** none of the approved AC/EC/NFR. Only non-gating Follow-ups: docs by `doc-writer`, the `PERF=1` benchmark record, the manual accessibility pass recorded in the PR (mandatory for NFR-6, not a deferral of an AC).

## Architecture review record
Architecture-reviewer (plan mode, one run allowed by the user) returned **BLOCK**: one CRITICAL, F1 (AC-42 and AC-110 deferred to Follow-ups). That verdict stands as the reviewer's real result; no second review was run. After the review F1 was removed (both ACs are in the plan: T8 + locked mcp test, T22) and the required corrections were made: F2 (MCP parses with `StartReviewSchema`; shared fixture), F3 (AC-67 asserts rejections, not only bytes), F4 (23 locked files, not a vague 22), F6 (no `NOT NULL` before the backfill, grep T2.A11), F7 (journal re-check, tag-based AC-111 test), F9 (executor extended, not replaced), F10 (grep T10.A9/A10), F11 (pure redaction helper, grep T5.A7), F13 (fairness limit in Risks), F15 (cascade scope in Risks), F16 (barrel import, grep T20.A7). F5, F8, F12, F14 needed no change.
