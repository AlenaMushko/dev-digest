# Plan: Eval Pipeline — curated gold set, mechanical scoring and run comparison
Plan for: eval-pipeline
Spec: specs/eval-pipeline/spec.md
Created: 2026-12-13
Status: approved
Mode: standard
Execution: single-agent — (a) two tracks (backend, ui) but strictly sequential (UI needs the API and contracts): not met; (b) 14 tasks (> 6): met; (c) wall-clock over tokens: not met. Only (b) holds, so the default applies. No subagents (user constraint): the main session writes the locked tests and runs the gates.
Arch plan review: required — new server module, contract + migration change, 2 packages (server, client), redaction of untrusted text on a persistence path.

## Goal
Add an `eval` server module (cases, frozen-snapshot runs, pure scorer, history / compare / dashboard) on top of the existing review engine, grounding, agent versioning, redaction and cost tracking, plus the client surfaces from the spec (FindingCard action, case modal, Evals tab, Eval Dashboard, compare modal). Start with the deterministic scorer; prove everything except the sensitivity run with model-free tests behind `pnpm verify:l06`.

## Non-goals
- All spec Non-goals: no LLM judge, no Run all agents / Promote vN / Run on save, no skill-owned cases UI or API, no cancel, no scheduled or CI runs, no export / import, no new design-system components, no change to the review pipeline or to `reviewer-core` logic.
- No change to `agents`, `skills`, `reviews` or `pulls` modules: the eval module reads them through its own ports.
- No paid run, no commit and no code before G2. No separate automated E2E framework for the evidence (T15 uses a manual screenshot and screen capture). The sensitivity run (T14) needs a separate explicit go because it spends tokens.

## Requirements review
- **B-1 resolved (G0).** `specs.py verify specs/eval-pipeline/spec.md` → `OK: matches the approval of 2026-12-13`. The spec is not edited.
- **B-2 removed.** `git ls-files -v -- server/package.json` → `H` (tracked normally, no skip-worktree; confirmed by the user and re-checked). `verify:l06` and `eval:sensitivity` live in `server/package.json`; no index change, no shell-script fallback. The outdated skip-worktree note was removed from `server/AGENTS.md`.
- R-1 — Migration policy. The server AGENTS says "add migrations via `pnpm db:generate`", the spec (AC-1, AC-49) requires a hand-written guard before every DROP / ALTER. Assumption: generate the migration (keeps `meta/` snapshot consistent), then prepend the guard `DO $$ … RAISE EXCEPTION … $$;` to the new SQL file before it is ever applied. Drizzle migrations run in one transaction, so a failing guard changes nothing.
- R-2 — Contract names. `EvalRun`, `EvalPerTrace`, `EvalCase` (`contracts/knowledge.ts:269-295`) and `EvalCaseInput`, `EvalRunRecord`, `EvalRunResult`, `EvalTrendPoint`, `EvalDashboard` (`contracts/eval-ci.ts:17-95`) have no readers (spec, grep-checked). Assumption: rename in place (same file, same export names where the meaning holds) rather than adding parallel `EvalV2*` types; `mcp/` typecheck is the drift signal (spec Backward compatibility).
- R-3 — Sidebar lives in `client/src/vendor/ui/nav.ts` (SKILLS LAB group, 3 items, no eval entry) with `nav.test.ts`; `app-shell/helpers.ts:42` already maps `/eval*` → key `eval`. Assumption: edit that file (it is the project's nav source), add key `eval`, href `/eval`. If `vendor/ui` turns out to be a generated copy, stop with NEEDS_CONTEXT.
- R-4 — Spec AC-36 / design 8 show tabs `Stats` and `CI`; only **Evals** is in scope (agent editor `TABS` has 3 tabs; `constants.ts:11-15`). Not added.
- R-5 — AC-2 says `source_finding_id` is NULL on finding delete; the FK is `ON DELETE SET NULL` in the migration. The same-agent duplicate check (AC-14) therefore only sees live findings, as intended.
- R-6 — AC-19 / EC-12: unique-violation detection must walk `err.cause` (`server/INSIGHTS.md` › "Detect unique violations through the Drizzle error cause chain"). The existing helper is `modules/skills/helpers.ts#isUniqueViolation`; importing it from another module breaks module boundaries. Assumption: a 6-line private copy in `modules/eval/helpers.ts` (no code migration of `skills`).
- R-7 — AC-17 needs "skill prompt blocks with full content as `loadPromptSkills` returns them". `reviews/repository.ts:55` exposes it through `skillRepo`; the eval module declares a port `EvalAgentReader` and the composition wiring adapts `skillRepo.loadPromptSkills` + agents repository (same pattern as onboarding `ports.ts` / `wiring.ts`). Decision (arch review F1): `loadPromptSkills` is not on the Container, so add a getter `promptSkillsRepo` to `platform/container.ts` (like `agentsRepo`; `skillsRepo` already exists but is the skills module's repository, which has no `loadPromptSkills`); `EvalAgentReader` is adapted in `wiring.ts` from `container.agentsRepo` + `container.promptSkillsRepo`. No import of `reviews` internals. `platform/container.ts` is in T7's Files owned.
- R-8 — LLM resolution for a run: `run-executor.ts:188` resolves `llm` through `runLog.step(...)` from the container for the agent's provider. T7 re-reads those lines and builds an `EvalLlmFactory` port over the same container call; no copy of review-executor logic beyond that.
- R-9 — Cost on seeded dev DB: the `design:` mocks show "Citation accuracy" / `Run on save` / `Promote`; spec alignment items 1 and 3 already decide these. Not re-opened.

## Decisions (standard)
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D-1 | Module layout | flat files vs `domain/` | `modules/eval/{routes,service,repository,ports,wiring,helpers,constants}.ts` + `domain/{scoring,case-validation,redact-case,hashes,builders}.ts` (pure, no DB / LLM / adapter / zod / drizzle / fastify imports) + application-layer `modules/eval/executor.ts` (orchestration: repo port, `LlmPort`, clock, `p-queue`; arch review F2) | Mirrors `onboarding/` (domain + ports + wiring); lets the scorer have an import-purity test (AC-29) | `onboarding/` listing; `onion-architecture` |
| D-2 | Scorer | greedy vs max bipartite | Kuhn augmenting path with the AC-24 candidate ordering, ~40 lines, no dependency | Needed for the greedy counter-example test; deterministic by construction | spec AC-24 |
| D-3 | Run lifecycle | in-process async after 202 | `service.startRun` inserts run + snapshot in one tx (partial unique index decides the race), then `void executor.run(runId)` with its own error boundary; boot reaper like onboarding | Single API instance assumption already documented in `app.ts`; no queue infra | `app.ts:80-100`; onboarding repository |
| D-4 | Concurrency 3 | custom pool vs existing `p-queue` | `p-queue` (already a server dependency, used in `platform/jobs.ts`) with `concurrency: 3`; a local `new PQueue` per run, awaited with `onIdle()`; the executor receives the queue factory as a dep so tests stay model-free and `domain/` keeps no hard import (the queue is created in `service.ts`/`wiring.ts`) | No new dependency; counter-based AC-18 test (max in-flight = 3) unchanged; do not reuse the global `jobs` queue (its `jobs` table mirroring is not needed and would couple runs to it) | spec AC-18; `platform/jobs.ts:1` |
| D-5 | Hashing | `node:crypto` + canonical JSON (sorted keys) | `domain/hashes.ts` `canonicalJson`, `sha256Hex` | Skill content inside `config_hash` (EC-20); `ci_fail_on` / `repo_intel` excluded | spec AC-17 |
| D-6 | Redaction | reuse `redactText` | `domain/redact-case.ts` wraps `_shared/redact.ts` over diff, files, meta; asserts line-count equality (throws on violation) | Counts aggregated per class for `redactions` response | spec AC-48; `redact.ts:61` |
| D-7 | List endpoints | scalar columns | explicit column lists in repository (`eval_runs` summary select), separate `getRunFull`; response Zod schemas without snapshot keys | AC-51 enforced structurally and by an it-test on payload keys | spec AC-51 |
| D-8 | Polling | hook with `refetchInterval` | `useEvalRun(runId)` TanStack Query, `refetchInterval: s => terminal ? false : 2000`; unmount stops it natively | no timers in components | spec AC-38 |
| D-9 | Chart / sparkline | new dependency vs existing UI kit | check `@devdigest/ui` for a chart primitive in T13; fallback inline SVG polyline (~30 lines) | no new dependency | spec NFR |
| D-10 | Seeded cases | fixtures module | `server/src/db/eval-fixtures.ts` (data only, ≥ 8 cases) consumed by `seed.ts` and by `eval-seed.test.ts` | seed and test share one source | spec AC-43 |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0 (T1).
- Commands run from inside the package dir (pnpm: server, client); everything through `scripts/agent/with-env.sh`.
- Schema policy: the migration is the one spec-mandated destructive change (unused `eval_runs` shape), guarded by AC-49; no other drops.
- Reuse list: `reviewPullRequest`, `groundFindings` hunk rule (via parsed `UnifiedDiff` from `adapters/git/diff-parser.ts`), `agent_versions` snapshot data, `redactText`, `getContext`, `loadPromptSkills`, `costUsd` from the engine, `Markdown` component, existing hooks pattern (`client/src/lib/hooks/*`, `api.ts`), existing modal / button / badge from `@devdigest/ui`.
- No model call in any automated test: fake LLM via `adapters/mocks.ts`; fake repositories behind the module ports.
- Case text is never logged; one log line per case: id, pass, tp/fp/fn, cost.
- `reviewer-core` is not edited (an edit would trigger server CI and is out of scope).
- i18n: all strings in `client/messages/en/eval.json` (extend; drop unused template keys); `agents.json` gets the tab label; sidebar label through nav.

## Interfaces (standard)
Server (NEW unless noted; stubbed in T1 with `throw new Error('NOT_IMPLEMENTED')`):
- `ExpectationSchema`, `EvalCaseInput`, `EvalCase`, `EvalCaseDraft` (`name, input_diff, input_files, input_meta, expected_output, stale_diff, existing_case_id, redactions`), `EvalRunSummary` (scalars of AC-21 + `dataset_version`, `config_version`), `EvalRunDetail`, `EvalRunResult`, `EvalCompare`, `EvalDashboard` (summary + single-agent variant), `EvalRunStartResponse = { run_id, status }` — `server/src/vendor/shared/contracts/eval-ci.ts` (+ client copy); replaces `citation_accuracy` with `grounding_pass_rate`.
- `scoreCase(expectations: Expectation[], findings: ScorableFinding[]): CaseScore` and `aggregateRun(scores: CaseScore[], grounding: {kept:number;dropped:number}[]): RunMetrics` — `modules/eval/domain/scoring.ts`, T3. `normalizePath(p: string): string`, `rangesOverlap(a, b): boolean` exported for tests.
- `validateCase(input: EvalCaseInput): { ok: true; value: NormalizedCase } | { ok: false; code: 'invalid_expectation'|'expectation_outside_diff'|'contradictory_expectations'|'too_large'; index?: number; indices?: [number, number] }` — `domain/case-validation.ts`, T4.
- `redactCase(c: { input_diff; input_files; input_meta }): { value; redactions: RedactionCounts }` — `domain/redact-case.ts`, T4.
- `buildDraft(ctx: DraftSource): EvalCaseDraft` — pure; `slugifyName(title, taken: Set<string>): string` — `domain/builders.ts`, T6.
- `freezeRun(input: { cases; agent; skillBlocks }): { cases_snapshot; agent_config; dataset_hash; config_hash; agent_version }` — `domain/hashes.ts`, T7.
- `executeRun(deps: { repo: EvalRunPort; llm: LlmPort; clock: () => Date }, runId: string): Promise<void>` — `executor.ts`, T7.
- `isComparable(a: RunSummary, b: RunSummary): { ok: true } | { ok: false; reason: 'dataset_changed'|'errors'|'no_previous' }`, `buildCompare(a: RunDetail, b: RunDetail): EvalCompare`, `buildDashboard(runs: RunSummary[], agent): EvalDashboard`, `computeAlert(latest, prev): Alert | null` — `domain/builders.ts`, T8.
- `EvalService` (`createCase`, `updateCase`, `deleteCase`, `listCases`, `draftFromFinding`, `startRun`, `getRun`, `listRuns`, `compare`, `dashboard`, `reapInterrupted`) — `modules/eval/service.ts`, `createEvalService(container)` in `wiring.ts`; `EvalService` itself receives only a `deps` object of ports.
- Routes (all `getContext`-scoped): `GET/POST /agents/:id/eval-cases`, `PUT/DELETE /eval-cases/:id`, `GET /findings/:id/eval-case-draft`, `POST/GET /agents/:id/eval-runs`, `GET /eval-runs/:id`, `GET /eval-runs/compare`, `GET /eval/dashboard` — `routes.ts`, registered in `modules/index.ts`.
- Scripts: `pnpm verify:l06`, `pnpm eval:sensitivity` — `server/package.json`, T9 / T14.

Client (NEW unless noted; stubs in T2):
- Hooks `client/src/lib/hooks/eval.ts`: `useEvalCases(agentId)`, `useSaveEvalCase()`, `useDeleteEvalCase()`, `useEvalCaseDraft(findingId, enabled)`, `useStartEvalRun(agentId)`, `useEvalRun(runId)`, `useEvalRuns(agentId, {limit, days})`, `useEvalCompare(a, b)`, `useEvalDashboard(agentId?)`; keys in `keys.ts`; re-export in `hooks/index.ts`.
- Components under `client/src/components/eval/`: `EvalCaseModal`, `EvalMetricCards`, `CompareRunsModal`, `RecentRunsTable`, `Sparkline`; `AgentEditor/_components/EvalsTab`; routes `client/src/app/eval/page.tsx`, `client/src/app/eval/[agentId]/page.tsx`.
- Existing: `FindingCard.tsx` (new action + prop `onTurnIntoCase`), `AgentEditor/constants.ts` (`TABS` + `evals`), `client/src/vendor/ui/nav.ts`.

## Locked acceptance tests (standard)
Written by the main session (no subagents) after Wave 0, RED-checked (`red_check.py`), then `lock_tests.py lock`. Names carry the AC id. They are in no task's Files owned. Implementer-owned internal unit tests are free.
| Test file (NEW) | Covers (AC ids) | Lane | Needs stubs from |
|---|---|---|---|
| `server/test/eval-scoring.test.ts` | AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29 (+ import-purity check) | unit | T1 |
| `server/test/eval-case-validation.test.ts` | AC-4, AC-5, AC-6, AC-47 | unit | T1 |
| `server/test/eval-redaction.test.ts` | AC-48 | unit | T1 |
| `server/test/eval-contract.test.ts` | AC-7 | unit | T1 |
| `server/test/eval-draft.test.ts` | AC-9, AC-10, AC-13, AC-14, AC-15 | unit (fakes) | T1 |
| `server/test/eval-run-executor.test.ts` | AC-16, AC-17, AC-18, AC-19, AC-20, AC-21, AC-22 | unit (fakes) | T1 |
| `server/test/eval-dashboard-builders.test.ts` | AC-32, AC-33, AC-50 | unit | T1 |
| `server/test/eval-migration-guard.test.ts` | AC-49 (static: guard precedes every DROP / ALTER) | unit | T1 |
| `server/test/eval-seed.test.ts` | AC-43 | unit | T1 |
| `server/test/eval-verify-script.test.ts` | AC-46 (asserts `verify:l06` is an explicit file list + contract check, names no `.it.` file and not `eval-sensitivity-report.test.ts`; the green run itself stays manual evidence) | unit | T1 |
| `server/test/eval-sensitivity-report.test.ts` | AC-45 (final gate only: parses `specs/eval-pipeline/sensitivity-report.md`, bad prompt below baseline on ≥ 1 metric, changed prompt moves ≥ 1; fails while the report is absent, so it is excluded from `verify:l06` and from G5 waves, run at G6 after T15) | unit | T1 |
| `server/test/eval-db.it.test.ts` | AC-1, AC-2, AC-3, AC-19 (concurrent POSTs), 42, 43 (double seed) | it (Docker) | T1 |
| `server/test/eval-routes.it.test.ts` | AC-31, AC-51 | it (Docker) | T1 |
| `client/src/components/eval/EvalCaseModal/EvalCaseModal.test.tsx` | AC-11, AC-12, AC-13, AC-15, AC-39, AC-40, AC-48 notice | client | T2 |
| `client/src/app/repos/[repoId]/pulls/[number]/_components/FindingCard/FindingCard.test.tsx` (extend: new `describe`, existing tests untouched) | AC-8 | client | T2 |
| `client/src/app/agents/[id]/_components/AgentEditor/_components/EvalsTab/EvalsTab.test.tsx` | AC-30, AC-36, AC-38, AC-41 | client | T2 |
| `client/src/components/eval/RecentRunsTable/RecentRunsTable.test.tsx` | AC-34, AC-35 | client | T2 |
| `client/src/app/eval/EvalDashboard.test.tsx` + `client/src/vendor/ui/nav.test.ts` (extend) | AC-37 | client | T2 |

AC-44 is manual (spec Verification); AC-45 and AC-46 have the cheap guard tests above in addition to manual evidence; AC-46's evidence is a green `verify:l06` recorded in the PR description. EC-1…EC-25 map to the rows above through their ACs (spec EC table).

## Waves (single-agent: ordered)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 contracts + migration + server stubs · T2 client stubs | — (gate G2) |
| gate | locked tests written, G3 RED, lock | T1, T2 |
| 1 | T3 scorer · T4 validation + redaction | G3 |
| 2 | T5 repository + case CRUD · T6 draft builder + endpoint | T3, T4 |
| 3 | T7 snapshot executor + runs API + reaper · T8 history / compare / dashboard | T5, T3 |
| 4 | T9 seed + `verify:l06` | T4, T5, T7, T8 |
| 5 | T10 hooks + i18n · T11 FindingCard + case modal | T8 (API), T2 |
| 6 | T12 Evals tab + runs table + compare modal · T13 dashboard routes + nav | T10, T11 |
| 7 | T14 sensitivity script (code only) | T7, T9 |
| final | G5/G6 gates; T15 paid sensitivity run (separate approval) | all |

## Tasks
### T1 — Contracts, migration and server stubs
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** Land the whole data shape and every symbol the locked tests import.
- **Covers:** AC-1, AC-2, AC-7, AC-49 (shape), EC-25
- **Files owned:** modify: `server/src/vendor/shared/contracts/eval-ci.ts`, `server/src/vendor/shared/contracts/knowledge.ts` (remove superseded Eval* exports), `client/src/vendor/shared/contracts/eval-ci.ts`, `client/src/vendor/shared/contracts/knowledge.ts`, `server/src/db/schema/eval.ts` · create: `server/src/db/migrations/0018_eval_pipeline.sql` (name from drizzle-kit may differ; generated with `meta/`), `server/src/modules/eval/domain/scoring.ts`, `server/src/modules/eval/domain/case-validation.ts`, `server/src/modules/eval/domain/redact-case.ts`, `server/src/modules/eval/domain/hashes.ts`, `server/src/modules/eval/domain/builders.ts`, `server/src/modules/eval/executor.ts`, `server/src/modules/eval/service.ts`, `server/src/modules/eval/repository.ts`, `server/src/modules/eval/ports.ts`, `server/src/modules/eval/wiring.ts`, `server/src/modules/eval/helpers.ts`, `server/src/modules/eval/constants.ts`, `server/src/modules/eval/routes.ts` (stubs) · unit tests (free): none
- **Read-only context:** `server/src/db/schema/eval.ts:7-37`, `schema/reviews.ts:30-50`, `contracts/eval-ci.ts:17-95`, `contracts/knowledge.ts:269-295`, `server/src/db/migrations/0017_*.sql`, `onboarding/{ports,wiring}.ts`
- **Steps:** 1. Contracts: `Expectation` (`expect` default `must_find`), case input / row (typed `expected_output`, `input_files: {path,content}[] | null`, `source_finding_id`), draft, run summary / detail (hashes never exposed; `dataset_version`, `config_version`), per-case result, compare, dashboard, start-run response; `grounding_pass_rate` replaces `citation_accuracy`; copy to the client folder; run `scripts/check-contracts.sh`. 2. Schema: `eval_cases` + `source_finding_id` (FK `findings` SET NULL), `created_at`, `updated_at`, unique `(owner_kind, owner_id, name)`; `eval_runs` per AC-21 + `workspace_id NOT NULL` (arch review F5; every repository method takes `workspaceId`, results are read through the scoped run) + partial unique index `(agent_id) WHERE status IN ('queued','running')`; `eval_run_results` (run FK cascade, case id (no FK), name, status, findings, dropped, tp/fp/fn, invalid_citations, expected, got, pass, duration, tokens, cost, error). 3. `pnpm db:generate`, then prepend the AC-49 guard (abort if either table has a row) before the first statement; do not apply. 4. Stubs with the exact signatures of Interfaces. 5. Typecheck server, client, and `mcp` (drift signal).
- **Insights to read:** `server/INSIGHTS.md` › "Detect unique violations through the Drizzle error cause chain"; › "Drizzle: decode `now()` with mapWith; setWhere reads the existing row" — | grep `migrat` entries before generating.
- **Skills:** `postgresql-table-design`, `drizzle-orm-patterns`, `zod`, `onion-architecture`
- **Risk:** high — contract + destructive migration.
- **Acceptance (typed):**
  - [T1.A1] cmd: typecheck server
  - [T1.A2] cmd: typecheck client
  - [T1.A3] cmd: contracts
  - [T1.A4] file: `server/src/modules/eval/domain/scoring.ts` exists
  - [T1.A5] grep: `citation_accuracy` in `server/src/vendor/shared/**` expect 0
  - [T1.A6] semantic: the migration's first executable statement is the row-count guard and it precedes every DROP / ALTER (risk: high)
- **Verify (local):** `pnpm typecheck` in server, client; `(cd mcp && npm run typecheck)`; `scripts/check-contracts.sh`.

### T2 — Client stubs
- **Track:** ui · **Wave:** 0 · **Depends on:** T1 (contracts)
- **Goal:** Export every component / hook the client locked tests import, rendering `null` / throwing `NOT_IMPLEMENTED`.
- **Covers:** — (enables RED for AC-8, AC-11, AC-12, AC-30, AC-34, AC-35, AC-36, AC-37, AC-38, AC-39, AC-40, AC-41)
- **Files owned:** create: `client/src/lib/hooks/eval.ts`, `client/src/components/eval/{EvalCaseModal,EvalMetricCards,CompareRunsModal,RecentRunsTable,Sparkline}/index.ts(x)`, `client/src/app/agents/[id]/_components/AgentEditor/_components/EvalsTab/{index.ts,EvalsTab.tsx}`, `client/src/app/eval/page.tsx`, `client/src/app/eval/[agentId]/page.tsx` · modify: `client/src/lib/hooks/index.ts`
- **Read-only context:** `client/src/lib/hooks/agents.ts`, `keys.ts`, `AgentEditor/_components/*` listing
- **Steps:** 1. Stub files only; no behaviour. 2. Typecheck.
- **Insights to read:** — · **Skills:** `frontend-architecture` · **Risk:** low
- **Acceptance (typed):**
  - [T2.A1] cmd: typecheck client
  - [T2.A2] file: `client/src/components/eval/EvalCaseModal/index.ts` exists
- **Verify (local):** `pnpm typecheck` in client.

### Gate between wave 0 and wave 1 — locked tests
Main session writes every file of the Locked acceptance tests table (behaviour from the spec Verification table, fakes for ports), runs `red_check.py` (failure must be an assertion or `NOT_IMPLEMENTED`), then `lock_tests.py lock`. Classify each locked test before the check: **behavioural** (scorer, validation, redaction, draft, executor, builders, UI behaviour) must be RED, failing on an assertion or `NOT_IMPLEMENTED`; **structural** (`eval-contract.test.ts` shape, `eval-migration-guard.test.ts` guard order, `eval-verify-script.test.ts` list, import-purity check inside `eval-scoring.test.ts`) may legitimately pass after T1/T9 — they are recorded as `structural-green` with the reason, not treated as a RED failure, and still get locked. `eval-seed.test.ts`, `eval-sensitivity-report.test.ts` and the `.it.` files are RED (missing fixtures/report/DB behaviour) or skipped without Docker, listed explicitly. Stop and report if a behavioural test is green or fails on an import/typo. Follow the existing rules: `red_check.py` → `lock_tests.py lock`; locked files are never edited afterwards (conflict → `NEEDS_CONTEXT`).

### T3 — Deterministic scorer (first implementation task)
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** Pure matching and metrics exactly per AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29.
- **Covers:** AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29; EC-1…EC-7
- **Files owned:** modify: `server/src/modules/eval/domain/scoring.ts` · unit tests (free): `server/test/eval-scoring-internal.test.ts`
- **Read-only context:** spec AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29 and "Scoring limits"
- **Steps:** 1. Own table tests first for edge cases beyond the locked ones (empty arrays, equal overlap ties, 1-to-many). 2. `normalizePath`, inclusive `rangesOverlap`, candidate ordering (overlap length desc, start asc, end asc, input index), Kuhn augmenting path over must_find expectations in array order; each finding counted once (TP or FP). `must_not_flag` expectations are never paired and never FN. **Before maximum matching**, every forbidden-hit finding (any finding overlapping a `must_not_flag` expectation per AC-23) is removed from the candidate set: it is never a TP, counts exactly once as FP and is labelled `forbidden_hit`, even if it also overlaps a `must_find` expectation (that expectation then stays FN unless another finding pairs it). Only the remaining findings enter the Kuhn matching (AC-24, AC-25, EC-4, EC-6); `aggregateRun` micro-average with `null` for zero denominators; grounding rate and `invalid_citations`; case pass rule. 3. No import of LLM, network, DB or `node:crypto` randomness.
- **Insights to read:** —
- **Skills:** `onion-architecture`, `typescript-expert`
- **Risk:** normal — core metric, but pure and fully tested.
- **Acceptance (typed):**
  - [T3.A1] test: `server/test/eval-scoring.test.ts` :: "AC-24"
  - [T3.A2] test: `server/test/eval-scoring.test.ts` :: "AC-26"
  - [T3.A5] test: `server/test/eval-scoring.test.ts` :: "AC-25" (includes: forbidden-hit finding that also overlaps a `must_find` → 1 FP, expectation FN)
  - [T3.A3] grep: `from '(\.\./)+(adapters|db|platform)|from '(zod|drizzle-orm|fastify|p-queue)|fetch\(|node:http` in `server/src/modules/eval/domain/` (all files) expect 0
  - [T3.A4] cmd: typecheck server
- **Verify (local):** typecheck + `vitest run test/eval-scoring*.test.ts`.

### T4 — Case validation and redaction
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** Zod-level and diff-aware validation, size limits, contradictory-expectation check, in-place redaction.
- **Covers:** AC-4, AC-5, AC-6, AC-47, AC-48; EC-19, EC-22, EC-23
- **Files owned:** modify: `server/src/modules/eval/domain/case-validation.ts`, `server/src/modules/eval/domain/redact-case.ts`, `server/src/modules/eval/constants.ts` · unit tests (free): `server/test/eval-validation-internal.test.ts`
- **Read-only context:** `server/src/modules/_shared/redact.ts:1-80`, `server/src/adapters/git/diff-parser.ts`, `reviewer-core/src/grounding.ts` (hunk rule), `server/src/modules/reviews/diff-loader.ts`
- **Steps:** 1. The service parses the (redacted) `input_diff` with `parseUnifiedDiff` and passes the `UnifiedDiff` to `validateCase` (domain imports types only, never the adapter; Zod stays in route schemas / contracts; arch review F3). Apply the same new-side hunk intersection as `groundFindings`; return the offending index. 2. Overlap check between must_find and must_not_flag with normalized paths. 3. Limits: 200 KB / 400 KB / 100 items / 120 chars (413 mapped in routes). 4. `redactCase` wraps `redactText` over diff, file contents and meta text, asserts equal line count, returns per-class counts; validation runs on the redacted diff. Scope also covers expectation free text and PR title/body of drafts; T7 redacts / truncates `eval_run_results.error` before persisting (arch review F8); `eval-redaction.test.ts` gets a case for each. Untrusted content: never used as a path on disk.
- **Insights to read:** —
- **Skills:** `zod`, `security`, `onion-architecture`
- **Risk:** high — untrusted input and secrets path.
- **Acceptance (typed):**
  - [T4.A1] test: `server/test/eval-case-validation.test.ts` :: "AC-5"
  - [T4.A2] test: `server/test/eval-case-validation.test.ts` :: "AC-47"
  - [T4.A3] test: `server/test/eval-redaction.test.ts` :: "AC-48"
  - [T4.A4] grep: `REDACTION_PATTERNS|new RegExp` in `server/src/modules/eval/**` expect 0 (no second pattern set)
  - [T4.A5] cmd: typecheck server
- **Verify (local):** typecheck + the three test files.

### T5 — Repository and case CRUD
- **Track:** backend · **Wave:** 2 · **Depends on:** T4
- **Goal:** Persist cases and expose create / update / delete / list.
- **Covers:** AC-3, AC-13, AC-42; EC-8 (case part)
- **Files owned:** modify: `server/src/modules/eval/repository.ts`, `server/src/modules/eval/service.ts` (case methods), `server/src/modules/eval/routes.ts` (case routes), `server/src/modules/eval/ports.ts`, `server/src/modules/eval/helpers.ts`, `server/src/modules/eval/wiring.ts`, `server/src/modules/index.ts` · unit tests (free): `server/test/eval-service-cases-internal.test.ts`
- **Read-only context:** `modules/agents/routes.ts` (route style), `modules/skills/helpers.ts` (unique violation), `modules/_shared/context.ts`
- **Steps:** 1. Repository: all queries carry `workspace_id`; owner check via agents port (404). 2. Create / update run `redactCase` then `validateCase` (422 with index, 413 on size) and the 100-case limit; duplicate name → 409 (unique violation through `err.cause`). 3. Save never starts a run or calls the LLM (the service has no LLM dependency in this path). 4. Delete leaves `eval_runs` untouched (no FK from results to cases). 5. List returns latest-run status per case via a scalar query on `eval_run_results` (latest run that included the case; AC-36).
- **Insights to read:** `server/INSIGHTS.md` › "Detect unique violations through the Drizzle error cause chain"
- **Skills:** `onion-architecture`, `fastify-best-practices`, `drizzle-orm-patterns`
- **Risk:** high — authz (workspace scoping) and a new module registration.
- **Acceptance (typed):**
  - [T5.A1] test: `server/test/eval-draft.test.ts` :: "AC-13"
  - [T5.A2] test: `server/test/eval-db.it.test.ts` :: "AC-3"
  - [T5.A3] test: `server/test/eval-db.it.test.ts` :: "AC-42"
  - [T5.A4] grep: `eval` in `server/src/modules/index.ts` expect >=1
  - [T5.A5] cmd: typecheck server
- **Verify (local):** typecheck + `eval-draft.test.ts`, `eval-service-cases-internal.test.ts`.

### T6 — Finding → case draft
- **Track:** backend · **Wave:** 2 · **Depends on:** T4
- **Goal:** `GET /findings/:id/eval-case-draft` builds an unsaved draft with no LLM call.
- **Covers:** AC-9, AC-10, AC-14, AC-15 (server side); EC-14, EC-15, EC-16, EC-17, EC-18
- **Files owned:** modify: `server/src/modules/eval/domain/builders.ts` (draft part), `server/src/modules/eval/service.ts` (`draftFromFinding`), `server/src/modules/eval/routes.ts` (draft route), `server/src/modules/eval/ports.ts` (`EvalFindingReader`), `server/src/modules/eval/wiring.ts` · unit tests (free): `server/test/eval-draft-internal.test.ts`
- **Read-only context:** `schema/reviews.ts:30-50`, `schema/pulls.ts` (`pr_files.patch`, `files_head_sha`), `modules/reviews/findings.ts:11-37`
- **Steps:** 1. Port reads finding + review (`agent_id`, `head_sha`) + `pr_files.patch` of the finding's file + PR title / body, workspace-scoped. 2. `buildDraft`: slug name with `-2/-3` suffix, `must_find` for accepted and `must_not_flag` for dismissed, `stale_diff` from SHA mismatch, `existing_case_id`, redaction counts. 3. Null patch → 422 `no_patch`; no agent → 422. 4. `confirm_stale` is enforced in T5's create path: the service recomputes staleness from `source_finding_id` and returns 409 `stale_diff_unconfirmed` (this task adds the recompute helper; T5 owns the route — order: T6 edits only the service method added by T5 through a single `assertStaleConfirmed` call, so run T6 right after T5).
- **Insights to read:** —
- **Skills:** `onion-architecture`
- **Risk:** normal
- **Acceptance (typed):**
  - [T6.A1] test: `server/test/eval-draft.test.ts` :: "AC-10"
  - [T6.A2] test: `server/test/eval-draft.test.ts` :: "AC-15"
  - [T6.A3] test: `server/test/eval-draft.test.ts` :: "AC-14"
  - [T6.A4] cmd: typecheck server
- **Verify (local):** typecheck + `eval-draft*.test.ts`.

### T7 — Snapshot executor, runs API, boot reaper
- **Track:** backend · **Wave:** 3 · **Depends on:** T3, T5
- **Goal:** `POST /agents/:id/eval-runs` freezes cases + config and executes them against `reviewPullRequest` with fakes in tests.
- **Covers:** AC-16, AC-17, AC-18, AC-19, AC-20, AC-21, AC-22; EC-8, EC-9, EC-10, EC-11, EC-12, EC-21
- **Files owned:** modify: `server/src/modules/eval/domain/hashes.ts`, `server/src/modules/eval/executor.ts`, `server/src/modules/eval/service.ts` (run methods), `server/src/modules/eval/repository.ts` (run methods), `server/src/modules/eval/routes.ts` (run start / get), `server/src/modules/eval/ports.ts`, `server/src/modules/eval/wiring.ts`, `server/src/app.ts` (boot reaper call, same try / warn pattern as onboarding), `server/src/platform/container.ts` (`promptSkillsRepo` getter) · unit tests (free): `server/test/eval-executor-internal.test.ts`
- **Read-only context:** `reviews/run-executor.ts:180-300` (llm resolution, engine call, cost), `reviews/repository.ts:55`, `modules/agents/repository.ts:164-226`, `onboarding/repository.ts` (claim, reap), `app.ts:80-110`
- **Steps:** 1. `startRun`: 422 `no_eval_cases`; one tx: read agent + `loadPromptSkills`, build snapshot, hashes, insert run `queued` — a unique-index violation (cause chain) → 409 with the active run id; no read-then-insert. 2. Respond 202, then `void executeRun`. 3. Executor reads only the snapshot: re-redact, parse diff, call `reviewPullRequest({ systemPrompt, model, diff, llm, strategy, skills })` with no repo-intel / memory / project docs; `p-queue` concurrency 3 (D-4); per-case result row; error cases excluded from denominators; all-error → `failed`; metrics from `aggregateRun`; cost sum or null. 4. Never log case text. 5. `reapInterrupted` marks `queued|running` as `failed / interrupted`, wired in `app.ts`.
- **Insights to read:** `server/INSIGHTS.md` › grep `reap|run-executor|cost` entries before editing.
- **Skills:** `onion-architecture`, `drizzle-orm-patterns`, `security`
- **Risk:** high — concurrency, snapshot immutability, paid LLM path.
- **Acceptance (typed):**
  - [T7.A1] test: `server/test/eval-run-executor.test.ts` :: "AC-17"
  - [T7.A2] test: `server/test/eval-run-executor.test.ts` :: "AC-18"
  - [T7.A3] test: `server/test/eval-run-executor.test.ts` :: "AC-19"
  - [T7.A4] test: `server/test/eval-run-executor.test.ts` :: "AC-20"
  - [T7.A5] test: `server/test/eval-run-executor.test.ts` :: "AC-22"
  - [T7.A6] test: `server/test/eval-db.it.test.ts` :: "AC-19"
  - [T7.A7] grep: `eval_cases|evalCases` in `server/src/modules/eval/executor.ts` expect 0 (executor reads the snapshot only)
  - [T7.A8] cmd: typecheck server
- **Verify (local):** typecheck + `eval-run-executor.test.ts`, `eval-executor-internal.test.ts`.

### T8 — History, compare, dashboard
- **Track:** backend · **Wave:** 3 · **Depends on:** T7
- **Goal:** Lightweight read endpoints and pure builders for comparability, alert and compare.
- **Covers:** AC-31, AC-32, AC-33, AC-35 (data), AC-50, AC-51; EC-2, EC-13, EC-24
- **Files owned:** modify: `server/src/modules/eval/domain/builders.ts` (compare / dashboard part), `server/src/modules/eval/service.ts`, `server/src/modules/eval/repository.ts` (scalar summary selects), `server/src/modules/eval/routes.ts` · unit tests (free): `server/test/eval-builders-internal.test.ts`
- **Read-only context:** spec AC-31, AC-32, AC-33, AC-34, AC-35, AC-50, AC-51
- **Steps:** 1. Summary selects list explicit scalar columns only; detail and compare read the snapshot columns. 2. `isComparable` (scope, status, errors, full `dataset_hash`); `computeAlert` (≥ 0.02 drop, boundary 0.019 vs 0.02, text names metrics and versions, no cause); `buildCompare` with warnings, per-case status incl. `absent`, `config_changed` from full hash, 422 `different_agents`. 3. Route order: register `/eval-runs/compare` before `/eval-runs/:id`. 4. 404 for foreign ids, including a foreign-workspace case in `eval-routes.it.test.ts`.
- **Insights to read:** —
- **Skills:** `onion-architecture`, `fastify-best-practices`
- **Risk:** normal
- **Acceptance (typed):**
  - [T8.A1] test: `server/test/eval-dashboard-builders.test.ts` :: "AC-32"
  - [T8.A2] test: `server/test/eval-dashboard-builders.test.ts` :: "AC-33"
  - [T8.A3] test: `server/test/eval-dashboard-builders.test.ts` :: "AC-50"
  - [T8.A4] test: `server/test/eval-routes.it.test.ts` :: "AC-51"
  - [T8.A5] test: `server/test/eval-routes.it.test.ts` :: "AC-31"
  - [T8.A6] cmd: typecheck server
- **Verify (local):** typecheck + builder tests.

### T9 — Curated set, seed, `verify:l06`
- **Track:** backend · **Wave:** 4 · **Depends on:** T4, T5, T7, T8
- **Goal:** ≥ 8 curated Security Reviewer cases, idempotent seed, and the verification command.
- **Covers:** AC-43, AC-46
- **Files owned:** create: `server/src/db/eval-fixtures.ts` · modify: `server/src/db/seed.ts`, `server/package.json` (`verify:l06`) · unit tests (free): none
- **Read-only context:** `server/src/db/seed.ts:20-60`, `docs/agent-prompts/` (Security Reviewer prompt), `_shared/redact.ts`
- **Steps:** 1. Fixtures: hard-coded secret (synthetic, left unchanged by `redactText`; the check is in the test), SSRF sink, missing `Retry-After`, clean `[]`, a `must_not_flag`, one multi-file diff, plus two more; all pass AC-5 / AC-47. 2. Seed inserts per name if absent. 3. `verify:l06` = `vitest run` over an **explicit file list** (no glob): `test/eval-scoring.test.ts test/eval-case-validation.test.ts test/eval-redaction.test.ts test/eval-contract.test.ts test/eval-draft.test.ts test/eval-run-executor.test.ts test/eval-dashboard-builders.test.ts test/eval-migration-guard.test.ts test/eval-seed.test.ts test/eval-verify-script.test.ts` `&& bash ../scripts/check-contracts.sh`. Excluded on purpose: every `*.it.test.ts` (Docker) and `eval-sensitivity-report.test.ts` (needs the paid report). No provider key, Docker or real LLM call needed; `eval-verify-script.test.ts` asserts the list contains no `.it.` and no sensitivity-report file.
- **Insights to read:** —
- **Skills:** `drizzle-orm-patterns`
- **Risk:** normal
- **Acceptance (typed):**
  - [T9.A1] test: `server/test/eval-seed.test.ts` :: "AC-43"
  - [T9.A2] test: `server/test/eval-db.it.test.ts` :: "AC-43"
  - [T9.A3] grep: `verify:l06` in `server/package.json` expect =1
  - [T9.A4] cmd: typecheck server
- **Verify (local):** typecheck + `eval-seed.test.ts`; the full `verify:l06` is the G5/G6 check.

### T10 — Client hooks and strings
- **Track:** ui · **Wave:** 5 · **Depends on:** T8, T2
- **Goal:** Data layer and i18n for every new screen.
- **Covers:** AC-38, AC-41 (strings)
- **Files owned:** modify: `client/src/lib/hooks/eval.ts`, `client/src/lib/hooks/keys.ts`, `client/src/lib/hooks/index.ts`, `client/messages/en/eval.json` (extend; remove unused template keys), `client/messages/en/agents.json` (`editor.tabs.evals`), `client/messages/en/prReview.json` (action label + hints) · unit tests (free): `client/src/lib/hooks/eval.test.tsx`
- **Read-only context:** `client/src/lib/hooks/{agents,brief,keys}.ts`, `client/src/lib/api.ts`, `client/messages/en/eval.json`
- **Steps:** 1. Mutations invalidate cases, runs and dashboard keys. 2. `useEvalRun` polls every 2 s until terminal (D-8). 3. 409 on start returns the active run id so the UI attaches (EC-12). 4. Keys test updated with the new key factory. 5. Keys named in the spec (`evals.turnIntoCase.hint*`, `evals.files.notSent`, `evals.stale.confirm`, `evals.scoring.limits`) exist.
- **Insights to read:** `client/INSIGHTS.md` — grep `hooks|keys|next-intl` before editing.
- **Skills:** `frontend-architecture`, `react-best-practices`
- **Risk:** normal
- **Acceptance (typed):**
  - [T10.A1] grep: `evals.files.notSent|"notSent"` in `client/messages/en/eval.json` expect >=1
  - [T10.A2] cmd: typecheck client
- **Verify (local):** typecheck + `eval.test.tsx`, `keys.test.ts`.

### T11 — FindingCard action and case modal
- **Track:** ui · **Wave:** 5 · **Depends on:** T10
- **Goal:** Design 12 action and design 7 modal (Run on save omitted).
- **Covers:** AC-8, AC-11, AC-12, AC-13, AC-15, AC-39, AC-40, AC-48 (notice); EC-14, EC-15, EC-16, EC-19
- **Files owned:** modify: `client/src/app/repos/[repoId]/pulls/[number]/_components/FindingCard/FindingCard.tsx` · create: `client/src/components/eval/EvalCaseModal/*` · unit tests (free): `EvalCaseModal` internal tests
- **Read-only context:** `FindingCard.tsx`, `FindingCard.test.tsx`, an existing modal in `client/src/components` (focus trap pattern), `@devdigest/ui` exports
- **Steps:** 1. Action enabled only for accepted / dismissed findings with an agent; disabled with hint otherwise. 2. Modal: Name, tabs Diff / Files / PR meta, JSON editor with valid / invalid badge, Finding skeleton, Save disabled on invalid JSON or invalid expectation, dismissed "must not flag — confirm", stale warning + confirm checkbox gating Save, redaction notice when total > 0, `existing_case_id` offer, result strip (icon + text), Run case only for saved cases, Files tab label "not passed to the model". 3. Text rendered as text; keyboard operable with focus trap.
- **Insights to read:** `client/INSIGHTS.md` — grep `modal|FindingCard`.
- **Skills:** `frontend-architecture`, `react-best-practices`, `next-best-practices`
- **Risk:** normal
- **Acceptance (typed):**
  - [T11.A1] test: `EvalCaseModal.test.tsx` :: "AC-15"
  - [T11.A2] test: `EvalCaseModal.test.tsx` :: "AC-39"
  - [T11.A3] test: `FindingCard.test.tsx` :: "AC-8"
  - [T11.A4] grep: `Run on save|runOnSave` in `client/src/components/eval/**` expect 0
  - [T11.A5] cmd: typecheck client
- **Verify (local):** typecheck + those test files.

### T12 — Evals tab, runs table, compare modal
- **Track:** ui · **Wave:** 6 · **Depends on:** T10, T11
- **Goal:** Design 8 and 9 (without Promote).
- **Covers:** AC-30, AC-34, AC-35, AC-36, AC-38 (UI), AC-41, AC-42 (confirm); EC-12, EC-13, EC-21
- **Files owned:** modify: `client/src/app/agents/[id]/_components/AgentEditor/constants.ts`, `client/src/app/agents/[id]/_components/AgentEditor/AgentEditor.tsx` (render the tab) · create: `AgentEditor/_components/EvalsTab/*`, `client/src/components/eval/{EvalMetricCards,RecentRunsTable,CompareRunsModal}/*`
- **Read-only context:** `AgentEditor.tsx`, `AgentEditor.test.tsx`, `AgentEditor/_components/*` (one existing tab), `client/src/components/**` diff / Markdown helpers
- **Steps:** 1. `?tab=evals`; metric cards with deltas or "—" + reason; case list rows (expected N / got M or "never run", chip or `empty []`, run / edit / delete with confirm); badge; **Run all evals (N)**; disabled while a run is active; limits help text; link to dashboard. 2. `RecentRunsTable` with select-two, warning mark. 3. `CompareRunsModal`: four metric cards, model / versions / config / dataset, line diff of prompts (simple LCS line diff, no dependency), one visible warning per entry, no Promote. 4. Loading / empty / error / populated states for each.
- **Insights to read:** `client/INSIGHTS.md` — grep `AgentEditor|tabs`.
- **Skills:** `frontend-architecture`, `react-best-practices`
- **Risk:** normal
- **Acceptance (typed):**
  - [T12.A1] test: `EvalsTab.test.tsx` :: "AC-36"
  - [T12.A2] test: `EvalsTab.test.tsx` :: "AC-38"
  - [T12.A3] test: `RecentRunsTable.test.tsx` :: "AC-34"
  - [T12.A4] grep: `Promote` in `client/src/components/eval/**` expect 0
  - [T12.A5] cmd: typecheck client
- **Verify (local):** typecheck + those test files and `AgentEditor.test.tsx`.

### T13 — Eval Dashboard routes and sidebar
- **Track:** ui · **Wave:** 6 · **Depends on:** T10, T12
- **Goal:** Designs 10 and 11 (without Run all agents) and the nav entry.
- **Covers:** AC-32 (banner and informational note), AC-37
- **Files owned:** modify: `client/src/vendor/ui/nav.ts`, `client/src/vendor/ui/nav.test.ts` (extend; not locked as an old test) · create: `client/src/app/eval/**`, `client/src/components/eval/Sparkline/*`
- **Read-only context:** `client/src/components/app-shell/helpers.ts:42`, an existing list page under `client/src/app/skills`
- **Steps:** 1. Nav item `eval` in SKILLS LAB. 2. All-agents page: rows, sparkline, recent runs table. 3. Single-agent page: alert banner or reason note, three metric cards with sparklines, trend chart, recent runs + compare, agent picker, 30-day range, **Run eval (N)**. 4. Sparkline / trend via D-9.
- **Insights to read:** —
- **Skills:** `frontend-architecture`, `next-best-practices`, `dataviz`
- **Risk:** normal
- **Acceptance (typed):**
  - [T13.A1] test: `EvalDashboard.test.tsx` :: "AC-37"
  - [T13.A2] grep: `Run all agents` in `client/src/app/eval/**` expect 0
  - [T13.A3] cmd: typecheck client
- **Verify (local):** typecheck + dashboard and `nav.test.ts`.

### T14 — Sensitivity script (code only)
- **Track:** backend · **Wave:** 7 · **Depends on:** T7, T9
- **Goal:** `pnpm eval:sensitivity` runs baseline → changed → bad prompt through the normal run path and writes the report.
- **Covers:** AC-44 (script); AC-45 (needs T15)
- **Files owned:** create: `server/scripts/eval-sensitivity.ts`, `server/src/modules/eval/sensitivity-prompts.ts` · modify: `server/package.json` (`eval:sensitivity`) · unit tests (free): `server/test/eval-sensitivity-internal.test.ts` (fake service: refuses non-isolated env, never touches a non-prefixed agent, leftover-prefix cleanup at startup, inconclusive → second baseline)
- **Read-only context:** `server/src/db/seed.ts` (script bootstrapping of the container), `modules/agents/service.ts` (prompt update)
- **Steps:** 0. Safety: refuse to start unless run against an isolated dev environment — `NODE_ENV !== 'production'`, DB name/URL matches the local dev or a dedicated test DB (explicit `--confirm-isolated` flag + env check), and it never edits the user's Security Reviewer: it **creates a throw-away agent** (`eval-sensitivity-<ts>`) copied from the seeded Security Reviewer with the seeded cases copied over, runs the three variants on it, and **keeps it** (with its run history) after the report is written: the compare modal for the screenshot and demo needs those runs. It is deleted only by an explicit step after the evidence is captured (T15 step 5, `pnpm eval:sensitivity --cleanup <agentId>`, same safety checks). No production or in-use agent configuration is mutated. 1. Variants only change that throw-away agent's `system_prompt`; run, poll. Recovery does not rely on `finally` alone: the throw-away agent is named with a fixed prefix and a startup step cleans up only **stale, idle** leftovers: `eval-sensitivity-*` agents of the current workspace that are older than a threshold (24 h), have no `queued|running` run and are not marked as holding pending evidence; their `eval_cases` (no FK) and runs go in the same transaction. It never deletes an agent with an active run (SIGKILL/crash/power loss); `finally` plus SIGINT/SIGTERM handlers are only the fast path. 2. Inconclusive rule per AC-44. 3. Markdown report: three metrics, `invalid_citations`, cost, model, config / dataset versions per variant. 4. Never in CI or `verify:l06`.
- **Insights to read:** —
- **Skills:** `onion-architecture`
- **Risk:** high — writes agent prompts (isolated throw-away agent only; leftover cleanup survives hard kills).
- **Acceptance (typed):**
  - [T14.A1] test: `server/test/eval-sensitivity-internal.test.ts` :: "AC-44"
  - [T14.A2] grep: `eval-sensitivity-` in `server/scripts/eval-sensitivity.ts` expect >=1
  - [T14.A4] test: `server/test/eval-sensitivity-internal.test.ts` :: "AC-44" (only agents named `eval-sensitivity-*` are mutated, never the seeded Security Reviewer id)
  - [T14.A3] cmd: typecheck server
  - [T14.A5] test: `server/test/eval-sensitivity-internal.test.ts` :: "AC-44" (agent and runs survive script end; cleanup skips agents with an active run or younger than the threshold; explicit `--cleanup` deletes agent, cases, runs)
- **Verify (local):** typecheck + the internal test.

### T15 — Recorded sensitivity run and evidence (needs explicit approval, paid)
- **Track:** backend · **Wave:** final · **Depends on:** all
- **Goal:** `specs/eval-pipeline/sensitivity-report.md` and the evidence the assignment checklist requires: a comparison screenshot and a short demo video.
- **Covers:** AC-45, AC-46 (recorded green run)
- **Files owned:** create: `specs/eval-pipeline/sensitivity-report.md`, `specs/eval-pipeline/evidence/compare-runs.png`, `specs/eval-pipeline/evidence/demo.<mp4|mov|gif>` (or a link in the report if the video is too large for git)
- **Steps:** 1. Stop and ask the user for the go (spends tokens, needs a provider key). 2. Run the script; keep the generated report; check AC-45 (bad prompt lower on ≥ 1 metric beyond baseline noise, changed prompt moves ≥ 1). 3. Record the `verify:l06` output. 4. Evidence by hand in the running app, no new E2E framework and no automation code: after the paid run open the agent's Evals tab, select two runs (baseline vs bad prompt), screenshot the **Compare runs** modal (four metric cards, version/config/dataset rows, warnings) → `compare-runs.png`; record a short screen capture (≈1–2 min: finding → Turn into eval case → Run all evals → run history → compare) with the OS recorder → `demo.*`. Both are listed in the PR description. 5. Only after both evidence files exist, delete the temporary agent with `pnpm eval:sensitivity --cleanup <agentId>` (never earlier, never automatically). Only the capture steps need the user's screen; if unavailable, report it as an open item rather than faking it.
- **Risk:** normal
- **Acceptance (typed):**
  - [T15.A1] file: `specs/eval-pipeline/sensitivity-report.md` exists
  - [T15.A3] file: `specs/eval-pipeline/evidence/compare-runs.png` exists
  - [T15.A4] semantic: a demo video (file or link in the report) shows the flow finding → case → run → compare (risk: normal)
  - [T15.A2] semantic: the report shows the bad prompt below baseline on at least one metric and the changed prompt moving at least one (risk: high)

## Risks
- Greedy vs maximum matching drift → locked counter-example test (T3).
- Migration applied by hand on a dev DB that already holds rows → AC-49 guard; the user is told to export first.
- In-process async runs die with the server → reaper (T7); accepted by the spec.
- 100 cases × LLM cost → only the case count is shown (spec decision); sensitivity script is manual.
- Dev DB missing the migration produces a 500 "Failed query" (`server/INSIGHTS.md`, 2026-12-09): the dev script and PR note say to run `pnpm db:migrate`.
- Locked-test conflict with the spec → `NEEDS_CONTEXT`, the user decides.
- `client/src/vendor/ui/nav.ts` may be generated (R-3) → stop and ask.

## Follow-ups
- e2e flow (agent-browser): finding → case → run → compare on seeded data with a fake provider (not planned here).
- Docs via `doc-writer` after verification: `server/README.md` API map, `client/README.md` route map, `docs/` design note; never spec / plan.
- `INSIGHTS.md` wrap-up by the main session (migration guard + drizzle-kit, partial unique index race).

## Proposed extras (not planned)
- Surface `redactions` counts in the run detail; a "re-run failed cases only" action; moving `isUniqueViolation` into `_shared` (would touch `skills`).

## Open questions / assumptions
- No open blockers; spec approved (G0) and `server/package.json` is tracked.
- Chart rendering (D-9) assumed to be inline SVG unless `@devdigest/ui` has a primitive.
- Test-file path of the dashboard suite (`client/src/app/eval/EvalDashboard.test.tsx`) is a plan decision; the Verification table names only the suite.
