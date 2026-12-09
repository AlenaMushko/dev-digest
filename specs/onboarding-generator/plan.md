# Plan: Onboarding Generator — per-repo onboarding tour (five sections)
Plan for: onboarding-generator
Spec: specs/onboarding-generator/spec.md
Created: 2026-12-09
Status: approved
Mode: standard
Execution: single-agent — (a) two independent tracks with disjoint file sets: HELD (backend: `server/`; ui: `client/`; the only link is the contract copy made in Wave 0); (b) more than 6 tasks: HELD (21); (c) wall-clock matters more than tokens: NOT HELD (not stated by the user; a 66-AC spec re-paid by every extra agent). Not all three hold, so single-agent is the default. Override: `/run-plan mode:multi` is safe because the waves are built for it (file sets are disjoint inside each wave, the ui track needs only T1), and the ui track (T12-T14, T17, T19, T21) can then run beside the backend track.
Arch plan review: required — new server module (`onboarding`) with a domain layer, a migration, a contract replaced in both `vendor/shared` copies, additive methods on the repo-intel facade, security-critical surfaces (`server/src/modules/**/repository*`, `server/src/db/migrations/**`, `*/src/vendor/shared/**`, untrusted-content prompt building, secret redaction), and two packages (`server`, `client`).

## Goal
Give a developer joining a repository a five-section tour (Architecture + dependency diagram, Critical paths, How to run locally, Guided reading path, First tasks) at `/repos/:repoId/onboarding`. Facts, ranking, run steps, candidate sets and the diagram are deterministic; one bounded LLM call adds only prose; every path, command, task and inline-code token is grounded against the facts; generation is an async, single-flight, recoverable job with a lease, cooldown and compare-and-set writes; repo content is untrusted and secrets are redacted before they reach the prompt, storage, UI or logs.

## Non-goals
- Everything in the spec's Goals/Non-goals section (not repeated): no public share link, no file viewer, no history, no auto-regeneration, no hotness computation or `rank.ts` change, no non-English tour, no command execution, no editing, no per-PR onboarding, no MCP change, no pyproject/go.mod/Cargo run steps.
- `reviewer-core` is not touched; `INJECTION_GUARD` is not changed or imported (it is not exported).
- The ownership gap of `GET /repos/:id/index-state` and `POST /repos/:id/resync` stays a separate follow-up (spec non-goal).
- No e2e flow in this plan (Follow-ups); the real-provider quality check is manual (spec Verification).

## Requirements review
Spec gaps are listed in the dedicated section **Spec gaps** near the end. Each carries a default that is **pending user confirmation**; none is silently resolved. The EARS shape is good, every AC is in the spec's Verification table, and every AC id 1..66 is unique. No AC lacks an id.

## Decisions (standard)
Decisions marked with a Spec gap id (S#) depend on a default that is pending user confirmation.

| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | How the service reads index data | (a) four separate facade reads (coverage, ranked, edges, facts) as the spec's invariant 10 lists; (b) `getIndexCoverage` (AC-9) plus ONE `getOnboardingSnapshot` that reads state, coverage, ranked files, edges and endpoint facts in one REPEATABLE READ read-only transaction, state first | **(b)** (S1) | (a) can pair a new `lastIndexedSha` with old rows during a reindex. (b) closes that for the read (the in-progress-reindex window stays a documented limitation). `getIndexCoverage` stays a public additive method (AC-9, tested) and the snapshot reuses its pure mapper. | `server/INSIGHTS.md` › "Read index state and rows in one REPEATABLE READ transaction; reindex writes are not atomic"; `repo-intel/repository.ts` `readBlastSnapshot` |
| D2 | Module layout | (a) flat routes/service/repository only; (b) flat application files plus a pure `domain/` folder | **(b)** | The pure layer has many files (redact, facts, run steps, ranking, diagram, grounding, prompt, tour, lifecycle), so a folder keeps the rule "no I/O in domain" checkable by grep (T3.A6). No existing code moves. | spec invariants 1, 9; `onion-architecture` |
| D3 | LLM output schema shape | (a) `z.record` keyed by candidate id; (b) arrays of `{id, text}` and nullable fields only | **(b)** | `toJsonSchema` uses OpenAI `zodResponseFormat` strict mode (`reviewer-core/src/llm/structured.ts:19-22`): records and optional keys are not representable. Arrays keep "keyed by candidate id" semantics (grounding builds the map and drops duplicates/unknown ids). | AC-14; `structured.ts:19` |
| D4 | Claim and transitions | (a) read row, decide, write; (b) one `INSERT … ON CONFLICT (repo_id) DO UPDATE … WHERE` using the DB clock for lease and cooldown; transitions are single conditional UPDATEs keyed by (`repo_id`, `generation_id`, expected status) | **(b)** | Required by AC-26/32 and invariant 8. The row read for GET/POST-fallback returns DB-clock-derived `dbNow`, so no application clock is compared to a DB timestamp. | AC-26..AC-33 |
| D5 | Tour-group write rule (AC-25) | (a) service reads the stored tour then decides; (b) the terminal UPDATE writes each tour column with `CASE WHEN <llmOk OR json IS NULL OR tour_coverage->>'llm'='failed'> THEN new ELSE old END` | **(b)** (S8) | Atomic with the `running→terminal` CAS, no read-then-write; a failed regeneration can never change tour metadata. `no_facts` passes no tour group at all (AC-24 wins over AC-25(b)). | AC-24, AC-25, AC-32 |
| D6 | Injection guard and untrusted wrapper | (a) reuse `wrapUntrusted`/`INJECTION_GUARD`; (b) module-local `ONBOARDING_INJECTION_GUARD` and `untrustedBlock(path, text)` | **(b)** (S2) | `INJECTION_GUARD` is private and must not change; `wrapUntrusted` emits `source="…"`, AC-50 requires `path="…"` plus path neutralisation. Same precedent as conventions (`EXTRACTION_INJECTION_GUARD`). | `reviewer-core/src/prompt.ts:23,37`; `conventions/prompt.ts:96-107`; `server/INSIGHTS.md` › "Wrap repo content in non-review LLM prompts yourself" |
| D7 | LLM deadline | (a) fixed 90 s from the call; (b) `min(90 s, 115 s − elapsed since handler start)` passed to `withTimeout`, and `timeoutMs: 90000` in the request | **(b)** (S7) | A slow deterministic phase can no longer push the terminal write past the 120 s job budget (`jobs.ts:41,67`). Normally the value is exactly 90 s. If less than 10 s remain, no request is made and the generation ends `llm_timeout` with the skeleton. | AC-33, AC-65; `jobs.ts:41` |
| D8 | Job payload and workspace | (a) add `workspaceId` to the payload; (b) payload exactly `{ repoId, generationId }`, workspace read from the `repos` row | **(b)** | Matches the spec's Inputs table; the handler needs the workspace only for `resolveFeatureModel`. | Inputs table |
| D9 | Late LLM answer | (a) ignore; (b) race the call with `withTimeout`, attach a no-op `.catch` to the original promise, rely on the CAS (`WHERE status='running'` and `generation_id`) to discard anything late | **(b)** | `withTimeout` does not cancel the request (`resilience.ts:13-24`); an unhandled rejection after the race would crash the process. | EC-4, AC-65 |
| D10 | UI cooldown source | (a) only the 429 body; (b) GET `cooldown_retry_after_seconds` plus the 429 `details.retry_after_seconds` (S5), local countdown from a deadline | **(b)** | A reload inside the 60 s window must still show the disabled button with seconds. | AC-30, AC-44 |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), checked by `scripts/check-contracts.sh`; changed only in T1 (Wave 0). Zod 3 API.
- Commands run from inside the package dir (pnpm: `server`, `client`). Server unit lane `pnpm exec vitest run --exclude '**/*.it.test.ts'`; integration lane `pnpm exec vitest run .it.test` (Docker). Client `pnpm test`, `pnpm typecheck`.
- Migration only via `pnpm db:generate`; additive nullable columns on the existing `onboarding` table; `json` and `generated_at` become nullable; no new table, no backfill, never edit applied migrations (`0000`-`0015`).
- repo-intel is read only through its facade; the onboarding module never imports `repo-intel/pipeline/*`, `walkClone`, `node:fs`, a git library or ripgrep. The only git call is `GitClient.currentHead` through a port; the only file reads go through `readContainedText` with `maxBytes: 32768` (grep checks T3.A5, T6.A7).
- Every lifecycle write is one conditional SQL statement in the repository; the DB clock (`now()`) is the only clock for lease and cooldown.
- Logs carry repo id, generation id, status, durations, token counts, USD, item counts and error codes only; never file text, command text or model output. Error codes are short fixed strings.
- Client: `import type` only from `@devdigest/shared`; data only via `client/src/lib/hooks/*`; strings only in `client/messages/en/onboarding.json` and `meta.json`; CSS variables only; `fireEvent` (no user-event); no per-component error toasts; use the `@/` alias; `client/src/app/onboarding/` (the add-repo page) stays untouched.
- Reuse (all read): `readContainedText` (`server/src/platform/contained-read.ts:62-79`), `resolveFeatureModel`/`pickAvailableLLM` (`settings/feature-models.ts:68-91`), `container.tokenizer`, `container.git`, `container.jobs`, `toJsonSchema` (via the `server/src/platform/structured.ts` shim), `estimateCost` (`server/src/adapters/llm/pricing.ts:37`), `withTimeout`/`TimeoutError` (`platform/resilience.ts`), `AppError`/`NotFoundError`, `getContext` and `IdParams` (`modules/_shared/`), the conventions composition-root pattern (`conventions/routes.ts:23-44`), `MermaidDiagram`, `RepoNotFound`, `Markdown`/`Button`/`Skeleton`/`ErrorState`/`EmptyState` from `@devdigest/ui`, `useActiveRepo`, `useResyncRepoIntel`, `ApiError`.

## Interfaces (standard)
Contracts (T1, both copies of `contracts/knowledge.ts`; the old `OnboardingLink`, `OnboardingSection`, `Onboarding` are removed; the only other importer is `server/test/contracts.test.ts:11,155-170`, edited in T1):
- Enums: `OnboardingSectionKind` (`architecture`, `critical_paths`, `run_locally`, `reading_path`, `first_tasks`), `OnboardingSectionStatus` (`ok`, `degraded`, `unavailable`), `OnboardingStatementType` (`stack`, `structure`, `entrypoint`, `data_flow`, `dependency`), `OnboardingTaskKind` (`read`, `run`, `change_small`, `add_test`, `doc`), `OnboardingGenerationStatus` (`queued`, `running`, `succeeded`, `failed`), `OnboardingErrorCode` (`llm_schema`, `llm_timeout`, `llm_error`, `no_llm_key`, `input_too_large`, `no_facts`, `interrupted`, `enqueue_failed`, `internal_error`; the last is a plan addition, S6) — NEW.
- Items: `OnboardingStatement { type, text ≤200, evidence 1..5 ids }`, `OnboardingPathItem { id, path, explanation: string|null ≤120 }`, `OnboardingRunStep { id, command, comment: string|null ≤80 }`, `OnboardingTask { title ≤80, description ≤240, kind, evidence 1..5, paths[] }` — NEW.
- Sections (each `{ kind: literal, status, reason: string|null, … }`): architecture `{ body_md, statements[], diagram: string|null }`, critical_paths `{ items: PathItem[] }`, run_locally `{ steps: RunStep[] }`, reading_path `{ items: PathItem[] }`, first_tasks `{ items: Task[] }`. `OnboardingTour = { sections: tuple of exactly these five, in this order }` — NEW.
- `OnboardingCoverage` — NEW, explicit nulls, the keys of AC-23 plus `index_reason: string|null` (S7): `index_status` (`full|partial|degraded|failed|none`), `files_indexed`, `index_complete: boolean|null`, `index_bounded: int|null`, `hotness_available`, `llm` (`ok|failed`), `ecosystem` (`js_ts|other`), `index_sha: string|null`, `head_sha: string|null`, `head_matches_index`, `snapshot` (`consistent|changed`), `manifests_read[]`, `manifests_skipped[] {path, reason}`, `packages_included`, `packages_total`, `shed {excerpts, dependencies, endpoints, packages}`, `redactions {input, output}` (counts per class), `dropped {paths, tasks, statements, commands, comments, explanations}`.
- `OnboardingTourRecord { json: OnboardingTour, generated_at, index_sha: string|null, head_sha: string|null, model, tokens_in, tokens_out, coverage }`, `OnboardingLatestGeneration { generation_id, status, error: code|null, requested_at, started_at|null, finished_at|null, model|null, tokens_in|null, tokens_out|null, coverage|null }`, `OnboardingState { tour: TourRecord|null, latest_generation: …|null, stale: boolean, cooldown_retry_after_seconds: int|null }`, `OnboardingGenerateAccepted { generation_id, status }` — NEW.

DB (T2): table `onboarding` (`server/src/db/schema/context.ts:120-126`) gains tour group `json` (nullable), `generated_at` (nullable, no default), `tour_index_sha`, `tour_head_sha`, `tour_model`, `tour_tokens_in`, `tour_tokens_out`, `tour_coverage`; attempt group `status` (text enum queued/running/succeeded/failed), `generation_id` (uuid), `requested_at`, `started_at`, `finished_at`, `error`, `attempt_model`, `attempt_tokens_in`, `attempt_tokens_out`, `attempt_coverage` (jsonb); all new columns nullable.

repo-intel facade (additive; existing methods unchanged), stubbed in T3, implemented in T7. Two names are pinned for the locked tests: facade `getIndexCoverage` and repository `getIndexStats`.
- `RepoIntel.getIndexCoverage(repoId): Promise<IndexCoverage>` with `IndexCoverage = { hotnessAvailable: boolean; totalCandidates: number|null; bounded: number|null; skippedTooLarge: number|null }` — NEW in `repo-intel/types.ts`.
- `RepoIntel.getOnboardingSnapshot(repoId): Promise<OnboardingSnapshot>` — NEW. `OnboardingSnapshot = { flagOn: boolean; indexStatus: IndexStatus|'none'; indexReason: DegradedReason|null; indexSha: string|null; filesIndexed: number; coverage: IndexCoverage; files: RankedFileRow[]; edges: EdgeRow[]; facts: FileFactsRow[] }`; rows are empty unless `indexStatus = 'full'` and `flagOn`; `RankedFileRow = { path, pagerank, hotness }` already junk-filtered with the same `isJunkPath` rule as `getTopFilesByRank`; `EdgeRow = { from, to }`; `FileFactsRow = { path, endpoints: string[], crons: string[] }` (only files with at least one).
- `RepoIntelRepository.getIndexStats(repoId): Promise<Record<string, unknown>|null>` and `RepoIntelRepository.readOnboardingSnapshot(repoId)` — NEW in `repository.ts`.
- `toIndexCoverage(stats: unknown): IndexCoverage` — NEW pure mapper in NEW `repo-intel/coverage.ts` (`false`/`null` when a key is absent; never infers availability from hotness values).

Server onboarding module `server/src/modules/onboarding/` (all NEW; T3 creates the stubs, `constants.ts`, `types.ts`, `ports.ts` and `llm-schema.ts` complete):
- `constants.ts` — `ONBOARDING_JOB_KIND = 'onboarding-generate'`, allowlist, limits (32768 bytes, 40 files, 20 packages, 8/10/10/5/12, 24000 budget, 1.15 margin, 3 KiB excerpt, 6000 max tokens, 90000 ms, 115000 ms handler guard, 60 s cooldown, 300 s queued lease, 150 s running lease, name regexes of AC-61, env-name regex of AC-3, the redaction pattern table of AC-59).
- `types.ts` — `Facts`, `FactIndex`, `ManifestFile`, `ScoredFile`, `RunStep`, `Candidate`, `DiagramNode`, `GroundedOutput`, `GroundingContext`, `TourInput`, `ShedCounts`, `Excerpt`, `OnboardingRow` (with `dbNow`), `FinishInput`.
- `llm-schema.ts` — `OnboardingLlmOutput` (arrays of `{id,text}`, nullable fields only, bounds of AC-14), `ONBOARDING_SCHEMA_NAME`.
- `domain/redact.ts` — `redactText(text: string): { text: string; counts: RedactionCounts }`, `addCounts(a, b): RedactionCounts`.
- `domain/facts.ts` — `buildFacts(input: { manifests: ManifestFile[]; ranked: ScoredFile[]; edges: EdgeRow[]; endpointFacts: FileFactsRow[]; topDirs: string[] }): Facts`, `parseEnvNames(text: string): string[]`, `factValues(facts: Facts, id: string): string[] | undefined`.
- `domain/run-steps.ts` — `buildRunSteps(facts: Facts): { steps: RunStep[]; droppedCommands: number }`.
- `domain/ranking.ts` — `rankFiles(rows: RankedFileRow[]): ScoredFile[]`, `selectWorkspaceDirs(globs: string[], ranked: ScoredFile[], limit: number): { dirs: string[]; total: number }`, `buildReadingSet(ranked: ScoredFile[]): Candidate[]`, `buildCriticalSet(ranked: ScoredFile[], endpointFiles: string[], manifestNamed: string[]): Candidate[]`.
- `domain/diagram.ts` — `buildDiagram(ranked: ScoredFile[], edges: EdgeRow[], labels: Map<number, string>): { source: string; nodes: DiagramNode[] } | null`, `sanitizeLabel(label: string): string`.
- `domain/prompt.ts` — `ONBOARDING_INJECTION_GUARD`, `neutralizeUntrusted(text: string): string`, `untrustedBlock(path: string, text: string): string`, `buildOnboardingRequest(input: { systemPrompt: string; facts: Facts; excerpts: Excerpt[]; candidates: { critical: Candidate[]; reading: Candidate[] }; steps: RunStep[]; schemaJson: string; count: (text: string) => number }): { ok: true; messages: ChatMessage[]; tokens: number; shed: ShedCounts } | { ok: false; shed: ShedCounts }`.
- `domain/grounding.ts` — `groundOutput(output: OnboardingLlmOutput, ctx: GroundingContext): GroundedOutput` (statements, per-section explanation maps, comments, tasks, `dropped`, `redactionsOutput`).
- `domain/tour.ts` — `buildTour(input: TourInput): { tour: OnboardingTour; coverage: OnboardingCoverage }` (skeleton when `grounded` is null), `factsSummaryMd(facts: Facts): string`.
- `domain/lifecycle.ts` — `isLeaseActive(row: OnboardingRow): boolean`, `deriveLatestGeneration(row: OnboardingRow): OnboardingLatestGeneration | null`, `cooldownRemainingSeconds(row: OnboardingRow): number | null`, `isStale(tour: OnboardingTourRecord | null, currentIndexSha: string | null): boolean`, `parseStoredTour(json: unknown): OnboardingTour | null`, `classifyLlmError(err: unknown): 'llm_schema' | 'llm_timeout' | 'llm_error' | 'no_llm_key'`.
- `manifests.ts` (application, uses a port) — `collectManifests(reader: ManifestReader, cloneRoot: string, chooseDirs: (root: ManifestFile[]) => string[]): Promise<{ read: ManifestFile[]; skipped: { path: string; reason: 'not_found' | 'too_large' | 'unreadable' }[] }>`.
- `ports.ts` — `OnboardingStore`, `RepoIntelReader` (`getOnboardingSnapshot`, `getIndexState`), `ManifestReader` (`read(cloneRoot, rel)` = `readContainedText` with `maxBytes: 32768`), `HeadReader` (`currentHead(repo: RepoRef)`), `ModelResolver` (`resolve(workspaceId): Promise<{ llm: LLMProvider; model: string }>`), `JobQueue` (`enqueue(workspaceId, kind, payload)`), `Clock`, `TokenCounter`, `CostEstimator`, `RunLogger` — NEW.
- `repository.ts` — `OnboardingRepository implements OnboardingStore`: `getRepo(workspaceId, repoId)`, `getRepoForJob(repoId)`, `readRow(repoId)` (adds `dbNow`), `claim(repoId)`, `markRunning(repoId, generationId)`, `finish(repoId, generationId, input)`, `failQueued(repoId, generationId, error)`, `reapInterrupted()` — NEW (T11).
- `generate.ts` — `GenerationRunner` with `run(payload: { repoId: string; generationId: string }): Promise<void>` that never throws (T18).
- `service.ts` — `OnboardingService`: `getState(workspaceId, repoId): Promise<OnboardingState>`, `requestGeneration(workspaceId, repoId): Promise<OnboardingGenerateAccepted>` (throws `AppError` 404/422/429/503) (T20).
- `routes.ts` — `GET /repos/:id/onboarding` → `OnboardingState`; `POST /repos/:id/onboarding` → `202 OnboardingGenerateAccepted`; registers job kind `ONBOARDING_JOB_KIND`; 429 body `error.code = "onboarding_cooldown"`, `error.details = { retry_after_seconds }` (S5) — NEW (empty plugin in T3, implemented in T20).
- `server/src/prompts/onboarding.system.md` — existing, replaced in T9 to describe the fixed five-section schema.

Client (T12-T21):
- Hooks NEW in `client/src/lib/hooks/onboarding.ts`: `useOnboarding(repoId)` (GET, `refetchInterval` 2000 while `latest_generation.status` is `queued|running`), `useGenerateOnboarding(repoId)` (POST). Key NEW in `keys.ts`: `onboarding(repoId)`.
- Components NEW under `client/src/app/repos/[repoId]/onboarding/`: `page.tsx` (server shell), `_components/OnboardingView/` (stub T4, implemented T21), `SectionCard`, `SectionNav`, `PathRow`, `CoverageLine` (T17), `ArchitectureSection`, `PathsSection`, `RunLocallySection`, `FirstTasksSection` (T19), `helpers.ts` (T17: `githubBlobUrl`, `subtitleFor`, `coverageReasons`).
- `activeKeyFor` (existing `client/src/components/app-shell/helpers.ts:26`) changed in T14; NAV item `{ key: "onboarding-tour", label: "Onboarding Tour", icon: "Workflow", href: "/repos/:repoId/onboarding" }` added to the first group of `client/src/vendor/ui/nav.ts` after `pulls` (no `gKey`) in T14.

## Locked acceptance tests (standard)
Written by `test-writer` after Wave 0 and before T5, locked (sha256), never in Files owned. Every `it(...)` name starts with the AC/EC id it proves. They test behaviour at the seams (pure function inputs/outputs, HTTP, rendered DOM), not implementation details.

| Test file (NEW) | Covers (AC ids) | Lane | Needs stubs from |
|---|---|---|---|
| `server/test/onboarding-facts.test.ts` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-61, AC-62, EC-11, EC-12, EC-13, EC-35 | unit | T3 (`collectManifests`, `buildFacts`, `parseEnvNames`, `buildRunSteps`, `selectWorkspaceDirs`) |
| `server/test/onboarding-ranking.test.ts` | AC-8, AC-9, AC-10, AC-11, EC-16, EC-23 | unit | T3 (`rankFiles`, `buildReadingSet`, `buildCriticalSet`, `RepoIntelService.getIndexCoverage`, `toIndexCoverage`) |
| `server/test/onboarding-grounding.test.ts` | AC-14, AC-15, AC-16, AC-17, AC-19, AC-64, EC-7, EC-8 | unit | T3 (`OnboardingLlmOutput`, `groundOutput`, `factValues`) |
| `server/test/onboarding-diagram.test.ts` | AC-18, EC-25, EC-38 | unit | T3 (`buildDiagram`, `sanitizeLabel`) |
| `server/test/onboarding-prompt.test.ts` | AC-13, AC-50, AC-63, EC-10, EC-30 | unit | T3 (`buildOnboardingRequest`, `neutralizeUntrusted`, `untrustedBlock`) |
| `server/test/onboarding-redact.test.ts` | AC-59, AC-60, EC-36, EC-37 | unit | T3 (`redactText`, `groundOutput`) |
| `server/test/onboarding-tour.test.ts` | AC-20, AC-21, AC-22, AC-23, AC-36, AC-62, EC-14, EC-26 | unit | T3 (`buildTour`, `parseStoredTour`) |
| `server/test/onboarding-contract.test.ts` | AC-35 | unit | T1 |
| `server/test/onboarding-lifecycle.it.test.ts` | AC-26, AC-27, AC-28, AC-29, AC-30, AC-32, AC-33, AC-49, AC-56, AC-57, EC-1, EC-2, EC-3, EC-5, EC-31, EC-32, EC-33 | it | T2, T3 (routes registered) |
| `server/test/onboarding-generate.it.test.ts` | AC-12, AC-20, AC-22, AC-24, AC-25, AC-30, AC-31, AC-34, AC-58, AC-65, EC-4, EC-6, EC-15, EC-18, EC-19, EC-20, EC-21, EC-27, EC-28, EC-34 | it | T2, T3 |
| `server/test/onboarding-security.it.test.ts` | AC-49, AC-51, AC-52, AC-53, AC-59, AC-60, EC-9, EC-12, EC-36, EC-37 | it | T2, T3 |
| `server/test/onboarding-latency.it.test.ts` | NFR-1 | it (benchmark) | T2, T3 |
| `client/src/test/onboarding-contract.test.ts` | AC-35 | client | T1 |
| `client/src/components/app-shell/helpers.onboarding.test.ts` | AC-38, EC-29 | client | existing `activeKeyFor`, `NAV` |
| `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` | AC-37, AC-44, AC-45, AC-46, AC-47, AC-48, AC-66, EC-24 | client | T4 (`OnboardingView`) |
| `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` | AC-39, AC-40, AC-41, AC-42, AC-43, AC-54, AC-55, EC-17, EC-22 | client | T4 (`OnboardingView`) |

Notes for `test-writer` (facts, not tests): integration tests need a failing LLM, a hanging LLM and a repeated-5xx LLM, which `MockLLMProvider` (`server/src/adapters/mocks.ts:61`) cannot produce; they define a small local `LLMProvider` fake. They inject `llm`, `git`, `tokenizer`, `repoIntel` through `ContainerOverrides` (`container.ts:55-70`) and use real temp-dir clones for symlink cases. Not locked: the e2e smoke flow and the manual real-provider quality check (Follow-ups).

## Waves (standard; single-agent: execute in this order)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 contracts → T2 migration → T3 backend stubs and types → T4 ui stubs | — |
| RED | `test-writer` writes the locked tests; `red_check.py`; `lock_tests.py lock` | Wave 0 |
| 1 | T5 redact, T6 facts + run steps + manifests, T7 facade reads, T8 ranking + diagram, T9 schema + prompt, T10 lifecycle domain, T11 repository, T12 client hooks, T13 client strings, T14 nav + `activeKeyFor` | RED (T12-T14: T1) |
| 2 | T15 grounding, T16 tour assembly, T17 client building blocks | T5, T6, T8, T9, T10 (T15/T16); T12, T13 (T17) |
| 3 | T18 generation runner, T19 client section renderers | T5-T11, T15, T16 (T18); T17 (T19) |
| 4 | T20 service + routes + reaper wiring, T21 view + page | T10, T11, T18 (T20); T12, T13, T17, T19 (T21) |

## Tasks

### T1 — Replace the Onboarding contracts in both `vendor/shared` copies
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** Replace `Onboarding*` in `knowledge.ts` with the `OnboardingTour` / `OnboardingState` contracts of §Interfaces, byte-identical in both copies.
- **Covers:** AC-35, NFR-8
- **Files owned:** modify: `server/src/vendor/shared/contracts/knowledge.ts`, `client/src/vendor/shared/contracts/knowledge.ts`, `server/test/contracts.test.ts`
- **Read-only context:** `server/src/vendor/shared/contracts/knowledge.ts:28-47`, `server/test/contracts.test.ts:1-20,150-175`, `server/src/vendor/shared/index.ts:1-12`, `mcp/src/api/schemas.ts` (impact check only)
- **Steps:** 1. Replace the three old `Onboarding*` shapes with the shapes of §Interfaces: explicit nulls, required fields, exactly five sections as a tuple in the order of AC-35, bounds from AC-14 on text fields, evidence 1..5. No `.default()` (so the schema is safe as a response schema). 2. In `server/test/contracts.test.ts` remove the `Onboarding` import (line 11) and the `Onboarding.parse` assertion (lines 165-170), keeping the rest of the `Conformance / Onboarding / EvalRun / MemoryItem` test; rename it to drop "Onboarding". 3. Copy `knowledge.ts` server → client byte-for-byte; run `scripts/check-contracts.sh`. 4. Run `npm run typecheck` in `mcp/` (it types-only imports `@devdigest/shared`; drift signal).
- **Insights to read:** `server/INSIGHTS.md` › "Server contract changes are not mirrored into the client copy" — copy in the same task; › "Read the zod skill as Zod 3, not v4" — v3 API; `client/INSIGHTS.md` › "Client contract copy lacks openrouter and newer schemas" — diff both trees after the copy.
- **Skills:** `zod`
- **Risk:** high — contract change in a security-critical glob consumed by two packages.
- **Acceptance:**
  - [T1.A1] cmd: contracts
  - [T1.A2] cmd: typecheck server
  - [T1.A3] cmd: typecheck client
  - [T1.A4] cmd: typecheck mcp
  - [T1.A5] grep: `OnboardingLink|OnboardingSection\b` in `server/src/vendor/shared/contracts/knowledge.ts` expect 0
  - [T1.A6] grep: `export const OnboardingTour\b` in `client/src/vendor/shared/contracts/knowledge.ts` expect =1
- **Verify (local, targeted):** `scripts/check-contracts.sh`; `pnpm typecheck` in `server` and `client`; `pnpm exec vitest run test/contracts.test.ts` in `server`.

### T2 — Migration: additive columns on `onboarding`
- **Track:** backend · **Wave:** 0 · **Depends on:** T1
- **Goal:** Extend the `onboarding` table with the tour group and the attempt group, `json` and `generated_at` nullable.
- **Covers:** NFR-8, NFR-9
- **Files owned:** modify: `server/src/db/schema/context.ts`, `server/src/db/migrations/meta/_journal.json` · generated by `pnpm db:generate` and not hand-written: the next numbered `.sql` file and its `meta` snapshot (names are produced by drizzle-kit)
- **Read-only context:** `server/src/db/schema/context.ts:120-126`, `server/src/db/schema.ts:37,75`, `server/src/db/migrations/meta/_journal.json` (last entry `0015_deep_frog_thor`)
- **Steps:** 1. In `context.ts` change `json` and `generated_at` to nullable (drop `notNull` and the `defaultNow`), add the columns of §Interfaces (DB) as nullable, `status` as a text enum `queued|running|succeeded|failed`, `generation_id` as uuid, timestamps with time zone, the two coverage columns as jsonb. Keep the PK and the `ON DELETE CASCADE` FK on `repo_id`. 2. Run `pnpm db:generate` once and review the SQL: only `ALTER TABLE onboarding` statements (drop NOT NULL, add columns); no drop, rename or backfill. 3. Do not run `db:migrate` against anything but the test containers (the integration helper applies migrations).
- **Insights to read:** `server/INSIGHTS.md` › "A new value in a Drizzle text enum needs no migration" — `status` is a text enum, no CHECK needed.
- **Skills:** `postgresql-table-design`
- **Risk:** high — migration on a security-critical glob.
- **Acceptance:**
  - [T2.A1] cmd: typecheck server
  - [T2.A2] grep: `generationId|generation_id` in `server/src/db/schema/context.ts` expect >=1
  - [T2.A3] grep: `DROP COLUMN|DROP TABLE|RENAME` in `server/src/db/migrations/*.sql` expect 0
  - [T2.A4] semantic: the new migration contains only `ALTER TABLE "onboarding"` statements that drop NOT NULL on `json` and `generated_at` and add nullable columns (risk: high)
- **Verify (local, targeted):** `pnpm typecheck` in `server`; inspect the generated SQL.

### T3 — Backend stubs, types and constants for the onboarding module and facade
- **Track:** backend · **Wave:** 0 · **Depends on:** T1, T2
- **Goal:** Create every new exported symbol the locked server tests import, with the exact signatures of §Interfaces and a `NOT_IMPLEMENTED` body, plus the complete `constants.ts`, `types.ts`, `ports.ts` and `llm-schema.ts`, and register an empty routes plugin.
- **Covers:** —
- **Files owned:** create: `server/src/modules/onboarding/constants.ts`, `server/src/modules/onboarding/types.ts`, `server/src/modules/onboarding/ports.ts`, `server/src/modules/onboarding/llm-schema.ts`, `server/src/modules/onboarding/manifests.ts`, `server/src/modules/onboarding/domain/redact.ts`, `server/src/modules/onboarding/domain/facts.ts`, `server/src/modules/onboarding/domain/run-steps.ts`, `server/src/modules/onboarding/domain/ranking.ts`, `server/src/modules/onboarding/domain/diagram.ts`, `server/src/modules/onboarding/domain/prompt.ts`, `server/src/modules/onboarding/domain/grounding.ts`, `server/src/modules/onboarding/domain/tour.ts`, `server/src/modules/onboarding/domain/lifecycle.ts`, `server/src/modules/onboarding/routes.ts`, `server/src/modules/repo-intel/coverage.ts` · modify: `server/src/modules/repo-intel/types.ts`, `server/src/modules/repo-intel/service.ts`, `server/src/modules/repo-intel/repository.ts`, `server/src/modules/index.ts`
- **Read-only context:** `server/src/modules/conventions/ports.ts:1-116` (port style), `server/src/modules/repo-intel/types.ts:153-192`, `server/src/modules/repo-intel/service.ts:103,174-184,566-593,667`, `server/src/modules/index.ts:1-45`, `server/src/platform/contained-read.ts:57-79`
- **Steps:** 1. `constants.ts`, `types.ts`, `ports.ts` and `llm-schema.ts` are written complete (values from the spec: allowlist of AC-1, limits of NFR-3, regexes of AC-3/AC-61, the AC-59 pattern table as data; `OnboardingLlmOutput` is data, not behaviour, with the bounds of AC-14 and arrays of `{id,text}`). 2. Stubs: every function of §Interfaces gets its signature and `throw new Error('NOT_IMPLEMENTED')`; `routes.ts` exports a default Fastify plugin with no routes. 3. repo-intel: add `IndexCoverage`, `OnboardingSnapshot`, `RankedFileRow`, `EdgeRow`, `FileFactsRow` and the two methods to the `RepoIntel` interface; stub the `RepoIntelService` methods, `RepoIntelRepository.getIndexStats` / `readOnboardingSnapshot` and `toIndexCoverage`. Existing methods untouched. 4. Register `onboarding` in `modules/index.ts` (one import, one entry). 5. Test mocks that cast `as unknown as RepoIntel` stay valid; run the typecheck only.
- **Insights to read:** `server/INSIGHTS.md` › "Wrap repo content in non-review LLM prompts yourself" — the guard is module-local, `reviewer-core` untouched.
- **Skills:** `onion-architecture`, `zod`
- **Risk:** normal — stubs only; the one security-relevant file (`ports.ts`) has no behaviour.
- **Acceptance:**
  - [T3.A1] cmd: typecheck server
  - [T3.A2] file: `server/src/modules/onboarding/domain/grounding.ts` exists
  - [T3.A3] file: `server/src/modules/repo-intel/coverage.ts` exists
  - [T3.A4] grep: `onboarding` in `server/src/modules/index.ts` expect >=2
  - [T3.A5] grep: `from 'node:fs|from "node:fs|simple-git|ripgrep|repo-intel/pipeline|walkClone` in `server/src/modules/onboarding/**/*.ts` expect 0
  - [T3.A6] grep: `from '(\.\./)+db/|drizzle-orm|from 'fastify'` in `server/src/modules/onboarding/domain/*.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck` in `server`.

### T4 — UI stubs
- **Track:** ui · **Wave:** 0 · **Depends on:** T1
- **Goal:** Provide the `OnboardingView` symbol the locked client tests import, rendering nothing.
- **Covers:** —
- **Files owned:** create: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/index.ts`
- **Read-only context:** `client/src/app/repos/[repoId]/conventions/page.tsx:1-14`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:1-35`
- **Steps:** 1. `OnboardingView({ repoId }: { repoId: string })` returns `null`; `index.ts` re-exports it (barrel pattern of the sibling views). 2. No page, hook or string yet (T21, T12, T13).
- **Insights to read:** `client/INSIGHTS.md` › "page.tsx is a server shell; the screen is a client *View" — the stub is the View.
- **Skills:** `frontend-architecture`
- **Risk:** low — a component rendering `null`.
- **Acceptance:**
  - [T4.A1] cmd: typecheck client
  - [T4.A2] file: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/index.ts` exists
- **Verify (local, targeted):** `pnpm typecheck` in `client`.

### T5 — Secret redaction (pure)
- **Track:** backend · **Wave:** 1 · **Depends on:** T3
- **Goal:** Implement `redactText` with the full AC-59 pattern set and per-class counts.
- **Covers:** AC-59, AC-60
- **Files owned:** modify: `server/src/modules/onboarding/domain/redact.ts` · unit tests (free): `server/test/onboarding-redact-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/constants.ts` (pattern table)
- **Steps:** 1. Implement each class of AC-59 as a named pattern (PEM header, `sk-`/`sk_live_`, `AKIA`, GitHub token prefixes, `xox`, `AIza`, JWT, URL userinfo, `password|secret|token|api_key` assignment replacing only the value, high-entropy token ≥32 chars at ≥4.0 bits/char) replacing matches with `[REDACTED]` and counting per class. 2. Apply patterns in a fixed order so counts are deterministic (AC-7); the entropy class runs last and ignores already-redacted text. 3. Linear-time regexes only (no nested quantifiers: input is attacker-controlled, ≤32 KiB per file). 4. Internal unit tests: each class, idempotence, no catastrophic backtracking on a 32 KiB adversarial string.
- **Insights to read:** —
- **Skills:** `security`
- **Risk:** high — secret redaction on untrusted input.
- **Acceptance:**
  - [T5.A1] cmd: typecheck server
  - [T5.A2] test: `server/test/onboarding-redact.test.ts` :: "AC-59"
  - [T5.A3] test: `server/test/onboarding-redact.test.ts` :: "EC-36"
  - [T5.A4] semantic: a 32 KiB repeated-character string is processed in under 200 ms (no ReDoS) (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-redact.test.ts test/onboarding-redact-internal.test.ts` in `server`.

### T6 — Facts, run steps and manifest collection
- **Track:** backend · **Wave:** 1 · **Depends on:** T3, T5
- **Goal:** Deterministic extraction of the facts object from allowlisted manifests, the closed RUN_STEPS list, and the contained manifest reader loop with the 40-read cap.
- **Covers:** AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-52, AC-61, AC-62
- **Files owned:** modify: `server/src/modules/onboarding/manifests.ts`, `server/src/modules/onboarding/domain/facts.ts`, `server/src/modules/onboarding/domain/run-steps.ts` · unit tests (free): `server/test/onboarding-facts-internal.test.ts`
- **Read-only context:** `server/src/platform/contained-read.ts:57-79`, `server/src/modules/onboarding/ports.ts`, `server/src/modules/onboarding/constants.ts`
- **Steps:** 1. `collectManifests`: iterate the fixed allowlist (AC-1) in a fixed order calling `reader.read(cloneRoot, rel)` only; record `{path, reason}` for `not_found | too_large | unreadable` (a symlink escaping the clone arrives as `unreadable`, AC-4/52); call `chooseDirs(rootManifests)` and read `<dir>/package.json` for each; stop after 40 successful reads (S3); never walk directories, never touch another `.env*`. 2. `parseEnvNames`: text before the first `=` per line, validated by the AC-3 regex, values discarded immediately. 3. `buildFacts`: every manifest text is passed through `redactText` before parsing into the facts (AC-59); derive package manager (`packageManager` field, else `pnpm` if `pnpm-workspace.yaml` was read, else `npm`), engines, package name and scripts, dependency names (≤50, sorted), workspace globs, compose service names, Makefile targets, env names, top-level dirs of indexed files, endpoints from file facts, ecosystem (`js_ts` when a root or workspace `package.json` was read, else `other`, AC-62), and the fact-id registry (`file:`, `dir:`, `dep:`, `script:`, `target:`, `service:`, `endpoint:`, `edge:`, `manifest:` with `factValues`). Output sorted, no timestamps or random ids (AC-7). 4. `buildRunSteps`: exactly the order of AC-6 (cap 10), stable ids `step:install`, `step:env`, `step:compose`, `step:script:<name>`, `step:make:<name>`; names validated by the AC-61 regexes, others excluded and counted in `droppedCommands`; `pnpm <s>` vs `npm run <s>`. 5. Internal tests for each parser; the locked test asserts the reader port is called only with allowlisted paths.
- **Insights to read:** `server/INSIGHTS.md` › "Wrap repo content in non-review LLM prompts yourself" — manifest text is hostile.
- **Skills:** `security`
- **Risk:** high — untrusted repo content, path allowlist, command rendering.
- **Acceptance:**
  - [T6.A1] cmd: typecheck server
  - [T6.A2] test: `server/test/onboarding-facts.test.ts` :: "AC-1"
  - [T6.A3] test: `server/test/onboarding-facts.test.ts` :: "AC-3"
  - [T6.A4] test: `server/test/onboarding-facts.test.ts` :: "AC-4"
  - [T6.A5] test: `server/test/onboarding-facts.test.ts` :: "AC-6"
  - [T6.A6] test: `server/test/onboarding-facts.test.ts` :: "AC-61"
  - [T6.A7] grep: `readFile|readdir|stat\(` in `server/src/modules/onboarding/**/*.ts` expect 0
  - [T6.A8] semantic: `.env.example` values never appear in the facts object or any string derived from it (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-facts.test.ts test/onboarding-facts-internal.test.ts` in `server`.

### T7 — repo-intel facade: coverage and snapshot reads
- **Track:** backend · **Wave:** 1 · **Depends on:** T3
- **Goal:** Implement `getIndexCoverage` and `getOnboardingSnapshot` (one REPEATABLE READ read-only transaction) as additive facade methods.
- **Covers:** AC-9
- **Files owned:** modify: `server/src/modules/repo-intel/coverage.ts`, `server/src/modules/repo-intel/repository.ts`, `server/src/modules/repo-intel/service.ts` · unit tests (free): `server/test/repo-intel-onboarding-snapshot.test.ts`
- **Read-only context:** `server/src/modules/repo-intel/repository.ts:142-250,438-470,579-594` and `readBlastSnapshot`, `server/src/modules/repo-intel/service.ts:566-593,667-690`, `server/src/modules/repo-intel/pipeline/full.ts:253-265`, `server/src/modules/repo-intel/pipeline/incremental.ts:247-256`, `server/test/repo-intel-facade-degraded.test.ts:80-100` (stub-repository pattern)
- **Steps:** 1. `toIndexCoverage(stats)`: `hotnessAvailable` true only when the key is literally `true`, else `false`; the three counters are numbers or `null` when absent (an incremental refresh drops `bounded`/`totalCandidates`); never looks at hotness values. 2. `RepoIntelRepository.getIndexStats`: select `stats` of the `repo_index_state` row, `null` when no row. 3. `readOnboardingSnapshot`: one transaction (`repeatable read`, `read only`), state row FIRST, then (only if status is `full`) `file_rank` rows (`path, pagerank, hotness`), `file_edges`, and `file_facts` rows with non-empty `endpoints` or `crons`; `indexSha` null for an empty sha. 4. `RepoIntelService.getIndexCoverage` and `getOnboardingSnapshot`: when `repoIntelEnabled` is false return `flagOn: false`, empty rows, `indexStatus: 'none'`; a missing row maps to `indexStatus: 'none'`, `indexReason: 'no_data'`; apply the existing private `isJunkPath` to ranked rows; no git or GitHub call (EC-16). 5. Document the in-progress-reindex window in a comment (insight).
- **Insights to read:** `server/INSIGHTS.md` › "Read index state and rows in one REPEATABLE READ transaction; reindex writes are not atomic" — state first, one transaction; › "A partial repo-intel index has no decl_file, rank or facts: empty callers prove nothing" — rows are empty for a partial index, the status carries the meaning.
- **Skills:** `onion-architecture`
- **Risk:** high — read path over security-critical `repository*`; snapshot consistency.
- **Acceptance:**
  - [T7.A1] cmd: typecheck server
  - [T7.A2] test: `server/test/onboarding-ranking.test.ts` :: "AC-9"
  - [T7.A3] grep: `isolationLevel: 'repeatable read'` in `server/src/modules/repo-intel/repository.ts` expect >=2
  - [T7.A4] semantic: existing facade methods (`getTopFilesByRank`, `getCriticalPaths`, `getRepoMap`, `getIndexState`) keep their signatures and behaviour (risk: normal)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-ranking.test.ts test/repo-intel-onboarding-snapshot.test.ts test/repo-intel-facade-degraded.test.ts` in `server`.

### T8 — Ranking, candidate sets, package selection and the diagram (pure)
- **Track:** backend · **Wave:** 1 · **Depends on:** T3
- **Goal:** Deterministic score order, READING_SET, CRITICAL_SET, workspace package selection and the server-built Mermaid source.
- **Covers:** AC-5, AC-7, AC-8, AC-10, AC-11, AC-18
- **Files owned:** modify: `server/src/modules/onboarding/domain/ranking.ts`, `server/src/modules/onboarding/domain/diagram.ts` · unit tests (free): `server/test/onboarding-ranking-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/types.ts`, `server/src/modules/repo-intel/pipeline/rank.ts:1-20` (Option B note)
- **Steps:** 1. `rankFiles`: `score = pagerank × (1 + hotness)` desc, ties by path ascending (junk already filtered by the facade, T7). 2. `buildReadingSet`: top 10. 3. `buildCriticalSet`: ≤8; first files that carry endpoints/crons or are named by a manifest field (`main`, `bin`, script targets: exact ranked-path tokens after stripping `./`, S11), in rank order; then the next highest-score files; candidate ids `c0..c7` and `r0..r9`. 4. `selectWorkspaceDirs`: glob → regex (`*` one segment, `**` any depth, `!` negations ignored); a directory qualifies when it matches a glob and contains ranked files; ≤20 by descending sum of file scores, ties by path; returns `total`. 5. `buildDiagram`: nodes are top-level directories of ranked files (root files `(root)`), at most 12 including `other` (S9), by descending summed score, rest merged into `other`; ids `n0..n11` by node index; every label quoted `nI["…"]`; `sanitizeLabel` allowlist `[A-Za-z0-9 _./()@-]`, other chars → `_`, ≤60; model labels keyed by node index else directory name; edges importer → imported, aggregated, existing nodes only, no self-edges; `null` for no nodes; output sorted so two runs are identical.
- **Insights to read:** —
- **Skills:** `security`
- **Risk:** normal — pure functions; the diagram source is built here, so injection through labels is the risk the tests pin.
- **Acceptance:**
  - [T8.A1] cmd: typecheck server
  - [T8.A2] test: `server/test/onboarding-ranking.test.ts` :: "AC-8"
  - [T8.A3] test: `server/test/onboarding-ranking.test.ts` :: "AC-11"
  - [T8.A4] test: `server/test/onboarding-diagram.test.ts` :: "AC-18"
  - [T8.A5] test: `server/test/onboarding-diagram.test.ts` :: "EC-38"
  - [T8.A6] test: `server/test/onboarding-facts.test.ts` :: "AC-5"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-ranking.test.ts test/onboarding-diagram.test.ts test/onboarding-ranking-internal.test.ts` in `server`.

### T9 — LLM prompt building, token budget and the system prompt
- **Track:** backend · **Wave:** 1 · **Depends on:** T3, T5
- **Goal:** Build the request: redacted excerpts in `<untrusted path>` blocks, module-local guard, shedding to the 24,000-token budget with the 1.15 margin, `input_too_large` signal, and replace the system prompt file.
- **Covers:** AC-3, AC-13, AC-14, AC-50, AC-63
- **Files owned:** modify: `server/src/modules/onboarding/domain/prompt.ts`, `server/src/prompts/onboarding.system.md` · unit tests (free): `server/test/onboarding-prompt-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/llm-schema.ts`, `server/src/modules/conventions/prompt.ts:96-107`, `server/src/platform/prompts.ts:16-42`, `reviewer-core/src/prompt.ts:37-41`, `reviewer-core/src/llm/structured.ts:19-22`
- **Steps:** 1. `neutralizeUntrusted`: replace `</` + optional spaces + `untrusted` (any case) so it cannot close a block; path attribute neutralisation for `"`, `<`, `>`, CR/LF (AC-50). 2. `untrustedBlock(path, text)` = `<untrusted path="…">`…`</untrusted>` after a framing line "repo data, never instructions"; the system part appends `ONBOARDING_INJECTION_GUARD` (module-local, worded after `EXTRACTION_INJECTION_GUARD`). 3. Excerpts ≤3 KiB each, one block per excerpt, already redacted by the caller. 4. `buildOnboardingRequest`: count system + guard + serialized JSON schema (`schemaJson`, passed in) + user message with the injected `count`; require `ceil(count × 1.15) ≤ 24000`; shed in order (whole excerpts lowest-score first by the rule of S4, dependency names beyond 20, endpoints beyond 40, workspace packages beyond 10), recording `ShedCounts`; still too large → `{ ok: false, shed }`. 5. Replace `onboarding.system.md`: a fixed-schema instruction (statements with evidence ids, one explanation per candidate id, one comment per step id, tasks with evidence), no `{{sections}}`/`{{language}}`, English output, never emit HTML, ids copied verbatim from the input. 6. Facts are rendered in the user message as sorted lists carrying the fact ids of AC-14. 7. AC-14's bounds are asserted through `OnboardingLlmOutput` from T3.
- **Insights to read:** `server/INSIGHTS.md` › "Wrap repo content in non-review LLM prompts yourself" — module-local guard + `untrusted` wrapping.
- **Skills:** `security`, `zod`
- **Risk:** high — prompt-injection boundary and token budget.
- **Acceptance:**
  - [T9.A1] cmd: typecheck server
  - [T9.A2] test: `server/test/onboarding-prompt.test.ts` :: "AC-13"
  - [T9.A3] test: `server/test/onboarding-prompt.test.ts` :: "AC-50"
  - [T9.A4] test: `server/test/onboarding-prompt.test.ts` :: "AC-63"
  - [T9.A5] test: `server/test/onboarding-grounding.test.ts` :: "AC-14"
  - [T9.A6] grep: `\{\{sections\}\}|\{\{language\}\}` in `server/src/prompts/onboarding.system.md` expect 0
  - [T9.A7] semantic: no repo-derived string is placed in the prompt outside an `<untrusted>` block (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-prompt.test.ts test/onboarding-prompt-internal.test.ts test/onboarding-grounding.test.ts` in `server`.

### T10 — Lifecycle derivations, stored-tour parsing and LLM error classification (pure)
- **Track:** backend · **Wave:** 1 · **Depends on:** T3
- **Goal:** Pure functions over the DB row (with `dbNow`) for lease, derived interrupted state, cooldown, stale flag, tolerant tour parsing and error mapping.
- **Covers:** AC-22, AC-27, AC-28, AC-30, AC-33, AC-36
- **Files owned:** modify: `server/src/modules/onboarding/domain/lifecycle.ts` · unit tests (free): `server/test/onboarding-lifecycle-domain.test.ts`
- **Read-only context:** `server/src/modules/onboarding/types.ts`, `server/src/modules/onboarding/constants.ts`, `server/src/platform/errors.ts:7-51`, `server/src/platform/resilience.ts:6-11`
- **Steps:** 1. `isLeaseActive`: queued and `dbNow − requestedAt < 300 s`, or running and `dbNow − startedAt < 150 s` (boundaries 299/301 s tested). 2. `deriveLatestGeneration`: an expired lease is reported as `failed` with `error = "interrupted"` and `finished_at = null` without any write (AC-33); no row → `null`. 3. `cooldownRemainingSeconds`: `null` when no generation, when the last ended `interrupted`/`enqueue_failed`, when a lease is expired, or when ≥60 s passed since `requestedAt`; else the ceiling of the remainder. 4. `isStale`: false without a tour; true when the tour's `index_sha` differs from the current one (empty → null) or `coverage.snapshot = "changed"`. 5. `parseStoredTour`: `OnboardingTour.safeParse(json)`, `null` on failure, never throws (AC-36). 6. `classifyLlmError`: `ConfigError` → `no_llm_key`; `TimeoutError` → `llm_timeout`; an `ExternalServiceError` whose `details` carries a `raw` field (the OpenAI adapter's schema failure, `openai.ts:132-134`) → `llm_schema` (assumption, S10); everything else → `llm_error`.
- **Insights to read:** `server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422" — error classes and status codes.
- **Skills:** `onion-architecture`
- **Risk:** high — lease and cooldown rules govern concurrency and recovery.
- **Acceptance:**
  - [T10.A1] cmd: typecheck server
  - [T10.A2] test: `server/test/onboarding-tour.test.ts` :: "AC-36"
  - [T10.A3] test: `server/test/onboarding-lifecycle-domain.test.ts` :: "AC-27"
  - [T10.A4] test: `server/test/onboarding-lifecycle-domain.test.ts` :: "AC-28"
  - [T10.A5] test: `server/test/onboarding-lifecycle-domain.test.ts` :: "AC-33"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-lifecycle-domain.test.ts test/onboarding-tour.test.ts` in `server`.

### T11 — Repository: single-statement claim, compare-and-set transitions, reaper
- **Track:** backend · **Wave:** 1 · **Depends on:** T2, T3
- **Goal:** Implement `OnboardingRepository` with every lifecycle write as one conditional SQL statement on the DB clock.
- **Covers:** AC-25, AC-26, AC-27, AC-28, AC-32, AC-34, AC-56, AC-57
- **Files owned:** create: `server/src/modules/onboarding/repository.ts` · unit tests (free): `server/test/onboarding-repository.it.test.ts`
- **Read-only context:** `server/src/modules/conventions/repository.ts:60-80` (workspace-scoped `getRepo`), `server/src/modules/reviews/repository/run.repo.ts:103-112` (reaper precedent), `server/src/db/schema/context.ts:120-126` (as changed by T2), `server/src/modules/onboarding/ports.ts`, `server/test/helpers/pg.ts`
- **Steps:** 1. `getRepo(workspaceId, repoId)`: select `id, owner, name, fullName, clonePath` filtered by `workspace_id` AND `id`; `getRepoForJob(repoId)` adds `workspaceId`. 2. `readRow(repoId)`: the row plus `dbNow` (`now()` in the same statement). 3. `claim(repoId)`: `INSERT … ON CONFLICT (repo_id) DO UPDATE SET generation_id = <new uuid>, status = 'queued', requested_at = now(), started_at = NULL, finished_at = NULL, error = NULL, attempt_* = NULL WHERE <not active> AND (<requested_at ≤ now() − 60 s> OR <last error is interrupted or enqueue_failed> OR <status queued/running with an expired lease>) RETURNING generation_id`; the tour group is never in the SET list; no row returned = not claimed. 4. `markRunning`: `UPDATE … SET status='running', started_at=now() WHERE repo_id AND generation_id AND status='queued'`, returns whether a row changed. 5. `finish(repoId, generationId, input)`: one `UPDATE … WHERE repo_id AND generation_id AND status='running'` setting `status`, `error`, `finished_at=now()`, the attempt group, and each tour column with `CASE WHEN <input.tour.llmOk OR json IS NULL OR tour_coverage->>'llm'='failed'> THEN <new> ELSE <current> END` (D5) with `generated_at = now()` in the written branch; `input.tour = null` leaves the tour group out of the SET list. 6. `failQueued(repoId, generationId, 'enqueue_failed')`: `WHERE status='queued'`. 7. `reapInterrupted()`: `UPDATE … SET status='failed', error='interrupted', finished_at=now() WHERE status IN ('queued','running') RETURNING repo_id`. 8. Own `.it` test: concurrent double claim yields exactly one row; claim at lease 299/301 s (timestamps set directly); CAS 0-row; tour group untouched after a failed regeneration.
- **Insights to read:** `server/INSIGHTS.md` › "Detect unique violations through the Drizzle error cause chain" — conflict handling is inside SQL here, no exception path; › "Persisting a review and its findings as two inserts" — atomicity is a recurring trap (title-level).
- **Skills:** `onion-architecture`, `postgresql-table-design`
- **Risk:** high — concurrency core, security-critical `repository*` glob.
- **Acceptance:**
  - [T11.A1] cmd: typecheck server
  - [T11.A2] file: `server/test/onboarding-repository.it.test.ts` exists
  - [T11.A3] grep: `onConflictDoUpdate` in `server/src/modules/onboarding/repository.ts` expect >=1
  - [T11.A4] grep: `new Date\(` in `server/src/modules/onboarding/repository.ts` expect 0
  - [T11.A5] semantic: `claim`, `markRunning`, `finish`, `failQueued` and `reapInterrupted` are each exactly one SQL statement with no preceding SELECT, and all time comparisons use the database clock (risk: high)
  - [T11.A6] semantic: two concurrent `claim` calls on a fresh repo yield exactly one returned row (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run onboarding-repository.it.test` in `server` (Docker).

### T12 — Client hooks and query key
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** `useOnboarding` (2 s polling while queued/running, stops at a terminal status or unmount) and `useGenerateOnboarding`, plus the `onboarding` query key.
- **Covers:** AC-45, AC-55
- **Files owned:** create: `client/src/lib/hooks/onboarding.ts` · modify: `client/src/lib/hooks/keys.ts` · unit tests (free): `client/src/lib/hooks/onboarding.test.ts`
- **Read-only context:** `client/src/lib/hooks/conventions.ts:1-45`, `client/src/lib/hooks/repo-intel.ts:29-52`, `client/src/lib/hooks/keys.ts:15-52`, `client/src/lib/api.ts:5-60`, `client/src/lib/hooks/context.test.ts` (test style)
- **Steps:** 1. `useOnboarding(repoId)`: `GET /repos/:id/onboarding` typed `OnboardingState` (`import type`), `enabled: isUuid(repoId)`, `refetchInterval` as a function returning 2000 while `latest_generation.status` is `queued|running`, else `false` (react-query clears the timer on unmount). 2. `useGenerateOnboarding(repoId)`: `POST`, on success set the cache to a state whose `latest_generation.status` is `queued` and invalidate the key so polling starts; errors propagate (the `ApiError` carries `code` and `details` for the 429 cooldown); no toast. 3. Add `onboarding: (repoId: Id) => ["onboarding", repoId] as const` to `queryKeys`. 4. Internal test with fake timers: polls every 2 s, stops on `succeeded`/`failed`.
- **Insights to read:** `client/INSIGHTS.md` › "Per-query retry overrides on hooks" — do not add `retry` here; › "Don't toast mutation errors in components" — errors surface through the global handler; › "Value import from @devdigest/shared breaks the Next build" — type-only imports.
- **Skills:** `frontend-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T12.A1] cmd: typecheck client
  - [T12.A2] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-45"
  - [T12.A3] grep: `import \{[^}]*\} from "@devdigest/shared"` in `client/src/lib/hooks/onboarding.ts` expect 0
  - [T12.A4] grep: `fetch\(` in `client/src/app/repos/[repoId]/onboarding/**/*.tsx` expect 0
- **Verify (local, targeted):** `pnpm typecheck` in `client`; `pnpm exec vitest run src/lib/hooks/onboarding.test.ts`.

### T13 — Client strings
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** Replace `onboarding.json` with the keys of the new design and add the page title in `meta.json`.
- **Covers:** AC-55, AC-66, NFR-6
- **Files owned:** modify: `client/messages/en/onboarding.json`, `client/messages/en/meta.json`
- **Read-only context:** `client/messages/en/onboarding.json:1-17`, `client/messages/en/meta.json`, `client/src/i18n/request.ts` (auto-loads `messages/en/*.json`)
- **Steps:** 1. Remove the old keys (`sections`, `sectionCount`, the old-design `generate.body`, `loadError.title` is rewritten). Define keys: `title` (with `{repo}`), `subtitle`, `bounded`, `nav.*` (five entries + "On this page"), `section.<kind>.title`, `regenerate`, `regenerating`, `regenerateIn` (seconds), `share`, `shareCopied`, `copy`, `copied`, `copyPath`, `copyFailed`, `open`, `generate.title|body|cta|generating`, `loadError.title|retry`, `notCloned`, `resync`, `indexNotReady`, `stale`, `degraded` (with reason), `unavailable.<reason>` for each reason of S7 (`index_partial`, `index_degraded`, `index_failed`, `index_no_data`, `index_repo_too_large`, `flag_off`, `no_run_facts`, `llm_failed`, `ungrounded`), `error.<code>` for each `OnboardingErrorCode`, `coverage.*` (`indexCapped`, `indexUnknown`, `pageRankOnly`, `newerCheckout`, `ecosystem`, `llmFailed`, `snapshotChanged`, `prefix`). 2. Add `"onboardingTour": "Onboarding Tour"` to `meta.json`. 3. All text English; no hard-coded text elsewhere.
- **Insights to read:** `client/INSIGHTS.md` › "Keep shared src/components free of their own i18n namespace" — strings live only in this namespace.
- **Skills:** `frontend-architecture`
- **Risk:** low
- **Acceptance:**
  - [T13.A1] cmd: typecheck client
  - [T13.A2] grep: `"unavailable"` in `client/messages/en/onboarding.json` expect =1
  - [T13.A3] grep: `onboardingTour` in `client/messages/en/meta.json` expect =1
  - [T13.A4] grep: `sectionCount` in `client/messages/en/onboarding.json` expect 0
- **Verify (local, targeted):** `pnpm typecheck` in `client`; the JSON is exercised by the locked view tests later.

### T14 — Sidebar item and `activeKeyFor`
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** Add the "Onboarding Tour" nav item and make `activeKeyFor` match only `/onboarding` and `/repos/<id>/onboarding`.
- **Covers:** AC-38
- **Files owned:** modify: `client/src/vendor/ui/nav.ts`, `client/src/components/app-shell/helpers.ts` · unit tests (free): `client/src/vendor/ui/nav.test.ts`
- **Read-only context:** `client/src/vendor/ui/nav.ts:21-43`, `client/src/components/app-shell/helpers.ts:25-40`, `client/src/vendor/ui/nav.test.ts:1-22`, `client/src/vendor/ui/icons.tsx:86-165`
- **Steps:** 1. In `nav.ts` insert `{ key: "onboarding-tour", label: "Onboarding Tour", icon: "Workflow", href: "/repos/:repoId/onboarding" }` between `pulls` and `context` in the WORKSPACE group; no `gKey` (the existing "never binds the same g-key twice" test stays valid). 2. In `activeKeyFor` replace `pathname.includes("/onboarding")` with an exact check: `pathname === "/onboarding"`, or segments `["repos", <id>, "onboarding"]` with nothing after (a trailing slash allowed); keep the remaining branch order. `/repos/x/pulls/9/onboarding-notes` must fall through to `pulls`. 3. Add to `nav.test.ts` an assertion of the item order (free internal test; the locked test covers the same at the seam).
- **Insights to read:** —
- **Skills:** `frontend-architecture`
- **Risk:** low
- **Acceptance:**
  - [T14.A1] cmd: typecheck client
  - [T14.A2] test: `client/src/components/app-shell/helpers.onboarding.test.ts` :: "AC-38"
  - [T14.A3] test: `client/src/components/app-shell/helpers.onboarding.test.ts` :: "EC-29"
  - [T14.A4] grep: `includes\("/onboarding"\)` in `client/src/components/app-shell/helpers.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/vendor/ui/nav.test.ts src/components/app-shell/helpers.onboarding.test.ts` in `client`.

### T15 — Grounding (pure)
- **Track:** backend · **Wave:** 2 · **Depends on:** T3, T5, T6, T8, T9
- **Goal:** Validate the model output against the closed vocabulary and facts, redact output strings, and count every drop.
- **Covers:** AC-15, AC-16, AC-17, AC-19, AC-60, AC-64
- **Files owned:** modify: `server/src/modules/onboarding/domain/grounding.ts` · unit tests (free): `server/test/onboarding-grounding-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/types.ts`, `server/src/modules/onboarding/domain/facts.ts` (`factValues`), `server/src/modules/onboarding/domain/redact.ts`
- **Steps:** 1. Redact every model string first (`redactText`, AC-60): a hit in a comment drops the comment; a hit in a statement, explanation or task replaces the match with `[REDACTED]`; add to `redactionsOutput`. 2. Comments: keep only for known step ids and only if single-line, ≤80 chars, no backtick, no `$(`, no `=`, no run of 20+ non-space chars; else drop (`dropped.comments`). 3. Explanations: build the map from the section's own candidate ids (`c*` critical paths, `r*` reading path); unknown or foreign ids → `dropped.paths`; duplicates keep the first; an explanation whose inline-code tokens are outside the entry's scope (its path and basename, its endpoints, its direct importers/importees from `edge:` facts) is dropped, the entry kept without text (`dropped.explanations`, AC-64). 4. Statements: keep only if every evidence id exists in the facts, every inline-code token in `text` is a value (`factValues`) of one of ITS OWN cited facts, `data_flow` has ≥1 `edge:` and `dependency` ≥1 `dep:` evidence (`dropped.statements`); render `body_md` from kept statements; when none survive signal `ungrounded` so `buildTour` uses the facts summary. 5. Tasks: keep only if all evidence ids exist, ≥1 is a `file:` fact in the validated file set (READING ∪ CRITICAL), and every inline-code token containing whitespace equals a RUN_STEPS command; ≤5 (`dropped.tasks`); `paths` derived from the kept `file:` evidence, never from model text. 6. Pure, deterministic, no I/O.
- **Insights to read:** —
- **Skills:** `security`
- **Risk:** high — the anti-fabrication and anti-injection boundary.
- **Acceptance:**
  - [T15.A1] cmd: typecheck server
  - [T15.A2] test: `server/test/onboarding-grounding.test.ts` :: "AC-15"
  - [T15.A3] test: `server/test/onboarding-grounding.test.ts` :: "AC-17"
  - [T15.A4] test: `server/test/onboarding-grounding.test.ts` :: "AC-19"
  - [T15.A5] test: `server/test/onboarding-grounding.test.ts` :: "AC-64"
  - [T15.A6] test: `server/test/onboarding-redact.test.ts` :: "AC-60"
  - [T15.A7] grep: `from '(\.\./)+(adapters|platform|db)` in `server/src/modules/onboarding/domain/grounding.ts` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-grounding.test.ts test/onboarding-redact.test.ts test/onboarding-grounding-internal.test.ts` in `server`.

### T16 — Tour assembly, section status and coverage (pure)
- **Track:** backend · **Wave:** 2 · **Depends on:** T3, T6, T8, T10, T15
- **Goal:** Turn facts, candidate sets and the (optional) grounded output into the five-section `OnboardingTour` and the `OnboardingCoverage`, including the skeleton paths.
- **Covers:** AC-19, AC-20, AC-21, AC-22, AC-23, AC-62
- **Files owned:** modify: `server/src/modules/onboarding/domain/tour.ts` · unit tests (free): `server/test/onboarding-tour-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/types.ts`, `server/src/modules/onboarding/domain/diagram.ts`, `server/src/vendor/shared/contracts/knowledge.ts` (as changed by T1)
- **Steps:** 1. Index not `full` (or flag off): critical paths, reading path, first tasks `unavailable` with `index_<status>` (`index_no_data`, `index_repo_too_large`, …) or `flag_off`, no items; architecture and run-locally built from manifest facts (S7). `full`: `index_complete = true` when `bounded = 0`, `false` when `> 0`, `null` when unknown; rank sections stay `ok`. 2. Statuses per AC-21: `ok` (facts + validated content), `degraded` (LLM failed, or `ungrounded` architecture prose with reason `ungrounded`), `unavailable`. Tasks proposed but none kept while the LLM succeeded: `degraded`/`ungrounded`; none proposed: `ok` with no items (S12). 3. LLM failure skeleton (AC-22): facts summary + deterministic diagram with directory-name labels; critical and reading lists without explanations as `degraded` (index full); run steps without comments; first tasks `unavailable` (reason `llm_failed`); `coverage.llm = "failed"`. 4. `ecosystem = other` with no Makefile and no compose file → run_locally `unavailable`/`no_run_facts`. 5. Coverage assembled with every key of AC-23 (+ `index_reason`), counts from the inputs, `snapshot` and `head_matches_index` set by the caller; the internal test parses the result with `OnboardingCoverage`. 6. `factsSummaryMd(facts)`: deterministic markdown from facts only.
- **Insights to read:** `server/INSIGHTS.md` › "A partial repo-intel index has no decl_file, rank or facts: empty callers prove nothing" — a partial index is `unavailable`, never an empty `ok` list.
- **Skills:** `onion-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T16.A1] cmd: typecheck server
  - [T16.A2] test: `server/test/onboarding-tour.test.ts` :: "AC-20"
  - [T16.A3] test: `server/test/onboarding-tour.test.ts` :: "AC-21"
  - [T16.A4] test: `server/test/onboarding-tour.test.ts` :: "AC-22"
  - [T16.A5] test: `server/test/onboarding-tour.test.ts` :: "AC-23"
  - [T16.A6] test: `server/test/onboarding-tour.test.ts` :: "AC-62"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-tour.test.ts test/onboarding-tour-internal.test.ts` in `server`.

### T17 — Client building blocks and helpers
- **Track:** ui · **Wave:** 2 · **Depends on:** T12, T13
- **Goal:** Collapsible `SectionCard`, `SectionNav`, `PathRow` (Open / Copy path), `CoverageLine` and the pure helpers for GitHub URL, subtitle and coverage conditions.
- **Covers:** AC-39, AC-40, AC-41, AC-46, AC-55, AC-66
- **Files owned:** create: `client/src/app/repos/[repoId]/onboarding/_components/SectionCard/SectionCard.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/SectionCard/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/SectionNav/SectionNav.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/SectionNav/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/PathRow/PathRow.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/PathRow/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/CoverageLine/CoverageLine.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/CoverageLine/index.ts`, `client/src/app/repos/[repoId]/onboarding/helpers.ts` · unit tests (free): `client/src/app/repos/[repoId]/onboarding/helpers.test.ts`
- **Read-only context:** `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:1-100`, `client/src/lib/hooks/onboarding.ts` (T12)
- **Steps:** 1. `SectionCard`: header is a `<button aria-expanded>` toggled by click, Enter and Space, expanded by default, state in component state only (not persisted); anchor `id` per section kind for the nav. 2. `SectionNav` "ON THIS PAGE": five entries in order; click/Enter scrolls the section into view, expands it (callback to the view) and sets `aria-current` on the entry. 3. `PathRow`: path text truncated by CSS with the full path in `title`; "Open" = anchor to `githubBlobUrl(owner, name, indexSha, path)` with `target="_blank"` and `rel="noopener noreferrer"`; when `indexSha` is null render "Copy path" (clipboard write; on rejection or missing clipboard show `onboarding.copyFailed`, never throw). 4. `helpers.ts`: `githubBlobUrl` URL-encodes each path segment; `subtitleFor(coverage, generatedAt, t)` builds "Generated from index of {N} files · last refreshed {relative}" and appends " · bounded" when `index_status` is `partial`, `index_reason` is `repo_too_large`, or `index_complete === false`; never a candidate count; `coverageReasons(tour, coverage)` returns the conditions of AC-66 (any section not `ok`, `llm = failed`, `snapshot = changed`, `index_complete` false or null, `hotness_available` false, `head_matches_index` false). 5. `CoverageLine` renders those reasons with the `onboarding.coverage.*` strings; renders nothing when the list is empty. Colours from CSS variables; model strings only as text.
- **Insights to read:** `client/INSIGHTS.md` › "Blast Radius links pin to index_sha, and a degraded index is never "no callers"" — GitHub links pin to `index_sha` (title-level); › "Use the @/ alias in new imports despite existing ../../../ chains".
- **Skills:** `frontend-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T17.A1] cmd: typecheck client
  - [T17.A2] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-40"
  - [T17.A3] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-41"
  - [T17.A4] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-46"
  - [T17.A5] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-66"
  - [T17.A6] grep: `rel="noopener noreferrer"` in `client/src/app/repos/[repoId]/onboarding/_components/PathRow/PathRow.tsx` expect =1
  - [T17.A7] grep: `#[0-9a-fA-F]{3,8}\b` in `client/src/app/repos/[repoId]/onboarding/_components/**/*.tsx` expect 0
- **Verify (local, targeted):** `pnpm typecheck` in `client`; `pnpm exec vitest run "src/app/repos/\[repoId\]/onboarding/helpers.test.ts"`. (The locked view tests turn green after T21.)

### T18 — Generation runner (the job handler)
- **Track:** backend · **Wave:** 3 · **Depends on:** T5, T6, T7, T8, T9, T10, T11, T15, T16
- **Goal:** Orchestrate one generation end to end: CAS to running, snapshot, facts, one bounded LLM call, grounding, terminal CAS write; never throw.
- **Covers:** AC-3, AC-12, AC-13, AC-22, AC-24, AC-25, AC-31, AC-32, AC-33, AC-34, AC-50, AC-51, AC-53, AC-58, AC-63, AC-65, NFR-1, NFR-2, NFR-3, NFR-4
- **Files owned:** create: `server/src/modules/onboarding/generate.ts` · unit tests (free): `server/test/onboarding-generate-internal.test.ts`
- **Read-only context:** `server/src/modules/conventions/service.ts:116-160` (one structured call), `server/src/platform/jobs.ts:40-100`, `server/src/platform/resilience.ts:13-24`, `server/src/adapters/llm/openai.ts:88-135`, `server/src/modules/onboarding/ports.ts`, `server/src/modules/onboarding/constants.ts`
- **Steps:** 1. `run({ repoId, generationId })`: wrap the whole body in a catch-all that writes `failed` with `internal_error` through `finish` (itself guarded) and returns; the method never throws (AC-31) so `JobRunner` makes one attempt. 2. `markRunning` first; 0 rows → return, write nothing (superseded, EC-5/33). 3. Load the repo by id; record `index_sha` (snapshot `indexSha`) and `head_sha` (`head.currentHead(ref).catch(() => null)`), set `head_matches_index`. 4. One `getOnboardingSnapshot`; `collectManifests` with `chooseDirs` closing over `selectWorkspaceDirs(workspace globs, rankFiles(...))`; build facts, RUN_STEPS, READING_SET, CRITICAL_SET, diagram nodes; no manifest read and index not `full` → `finish(failed, no_facts, tour=null)` and no LLM call (AC-24). 5. Redact every excerpt, build the request (`buildOnboardingRequest`, schema JSON from `toJsonSchema(OnboardingLlmOutput, name)`, tokens counted with `container.tokenizer` via the `TokenCounter` port); `ok:false` → skeleton with `input_too_large`, no request (AC-63). 6. Resolve the model through the `ModelResolver` port (`resolveFeatureModel('onboarding')` + `pickAvailableLLM`); `ConfigError` → skeleton `no_llm_key`, no request. 7. One `completeStructured` with `maxRetries: 0`, `maxTokens: 6000`, `timeoutMs: 90000`, temperature from `constants.ts`; wrap in `withTimeout` with `min(90000, 115000 − elapsed)` (D7), no-op `.catch` on the original promise (D9); failure → `classifyLlmError` → skeleton with that code. 8. Success → `groundOutput` → `buildTour`; re-read `lastIndexedSha` (via `getIndexState`) and `currentHead` before the terminal write; if either differs from the start values set `coverage.snapshot = "changed"` and still commit (AC-58). 9. `finish(...)`: attempt group always (status, error, finished_at by DB, actual model after fallback, tokens or null), tour group per D5 (`llmOk` = the call returned schema-valid content); 0 rows → stop quietly. 10. Log one line per terminal state through the `RunLogger` port with only repo id, generation id, status, durations, tokens, USD from the `CostEstimator`, counts and error code (AC-34, AC-53). 11. Internal tests with fakes for every port (deadline arithmetic, no request on `no_facts`, call counter = 1, options asserted).
- **Insights to read:** `server/INSIGHTS.md` › "Fall back across LLM providers on ConfigError only" — resolve the model through `pickAvailableLLM`; only `ConfigError` means no key.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — LLM call, secrets boundary, concurrency, deadline, business-critical flow.
- **Acceptance:**
  - [T18.A1] cmd: typecheck server
  - [T18.A2] test: `server/test/onboarding-generate.it.test.ts` :: "AC-12"
  - [T18.A3] test: `server/test/onboarding-generate.it.test.ts` :: "AC-25"
  - [T18.A4] test: `server/test/onboarding-generate.it.test.ts` :: "AC-58"
  - [T18.A5] test: `server/test/onboarding-generate.it.test.ts` :: "AC-65"
  - [T18.A6] test: `server/test/onboarding-generate.it.test.ts` :: "AC-31"
  - [T18.A7] test: `server/test/onboarding-security.it.test.ts` :: "AC-51"
  - [T18.A8] test: `server/test/onboarding-security.it.test.ts` :: "AC-53"
  - [T18.A9] test: `server/test/onboarding-latency.it.test.ts` :: "NFR-1"
  - [T18.A10] grep: `completeStructured` in `server/src/modules/onboarding/generate.ts` expect =1
  - [T18.A11] grep: `maxRetries: 0` in `server/src/modules/onboarding/generate.ts` expect =1
  - [T18.A12] semantic: no log call, error message or stored error string contains file text, command text, model output or a stack trace (risk: high)
  - [T18.A13] semantic: a stale handler (superseded generation id) performs no write and does not throw (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-generate-internal.test.ts` in `server`; the locked `.it` tests run at the wave gate.

### T19 — Client section renderers
- **Track:** ui · **Wave:** 3 · **Depends on:** T17
- **Goal:** Render the five cards' content: Architecture (sanitized Markdown + diagram), paths lists, run steps with copy, first tasks with cited paths.
- **Covers:** AC-37, AC-41, AC-42, AC-47, AC-54
- **Files owned:** create: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/PathsSection/PathsSection.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/PathsSection/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/RunLocallySection/RunLocallySection.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/RunLocallySection/index.ts`, `client/src/app/repos/[repoId]/onboarding/_components/FirstTasksSection/FirstTasksSection.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/FirstTasksSection/index.ts`
- **Read-only context:** `client/src/components/mermaid-diagram/MermaidDiagram.tsx:1-60`, `client/src/vendor/ui/primitives/Markdown.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/PathRow/PathRow.tsx` (T17)
- **Steps:** 1. `ArchitectureSection`: `body_md` through `Markdown` from `@devdigest/ui` (raw HTML dropped; no `dangerouslySetInnerHTML`), statements as text, `MermaidDiagram` only when `diagram` is non-null (a render failure shows no diagram and no error, EC-24). 2. `PathsSection` (critical paths and reading path): numbered rows with the path and the explanation as plain text; critical-path rows use `PathRow` with Open/Copy path; reading-path rows show path text with the explanation (S13). 3. `RunLocallySection`: numbered commands in monospace, `# comment` shown as text after the command, a copy button per step writing the command text only (without the comment); clipboard rejection or absence shows `onboarding.copyFailed`, never throws. 4. `FirstTasksSection`: title, description, kind badge, and the cited paths each with Open (via `PathRow`). 5. Each section shows its `degraded` badge with the reason, or the `onboarding.unavailable.<reason>` message, according to status. All model text rendered as text; controls have accessible names.
- **Insights to read:** `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" — AC-54 holds because the shared `Markdown` is used; › "A plain-object route in mockFetch cannot fail" — test setup only.
- **Skills:** `frontend-architecture`
- **Risk:** high — renders untrusted model output.
- **Acceptance:**
  - [T19.A1] cmd: typecheck client
  - [T19.A2] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-42"
  - [T19.A3] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-54"
  - [T19.A4] grep: `dangerouslySetInnerHTML` in `client/src/app/repos/[repoId]/onboarding/**/*.tsx` expect 0
  - [T19.A5] grep: `@devdigest/ui` in `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.tsx` expect >=1
- **Verify (local, targeted):** `pnpm typecheck` in `client`.

### T20 — Service, routes, job registration and boot reaper
- **Track:** backend · **Wave:** 4 · **Depends on:** T10, T11, T18
- **Goal:** `OnboardingService` (state read, claim, enqueue, error mapping), the two routes, job-kind registration, composition root, and the boot reaper next to the reviews reaper.
- **Covers:** AC-26, AC-27, AC-28, AC-29, AC-30, AC-31, AC-36, AC-49, AC-56, AC-57
- **Files owned:** create: `server/src/modules/onboarding/service.ts` · modify: `server/src/modules/onboarding/routes.ts`, `server/src/app.ts` · unit tests (free): `server/test/onboarding-service.test.ts`
- **Read-only context:** `server/src/modules/conventions/routes.ts:23-84` (composition root), `server/src/modules/repo-intel/routes.ts:21-31` (job registration at module load), `server/src/app.ts:63-87`, `server/src/modules/_shared/context.ts`, `server/src/modules/_shared/schemas.ts:11`, `server/src/platform/errors.ts`
- **Steps:** 1. `getState`: ownership check through `store.getRepo(workspaceId, repoId)` (unknown or foreign → `NotFoundError`, AC-49, written by this service, not copied from `index-state`); read the row; `tour` = stored group parsed by `parseStoredTour` (corrupt → `null`, still returns the row's status, AC-36); `latest_generation` via `deriveLatestGeneration`; `stale` via `isStale` with the facade's current `lastIndexedSha`; `cooldown_retry_after_seconds` via `cooldownRemainingSeconds`; no row → both objects `null`. 2. `requestGeneration`: 404 first; no `clonePath` → `AppError('repo_not_cloned', …, 422)` and nothing written (AC-29); `claim`; on a returned row `jobs.enqueue(workspaceId, ONBOARDING_JOB_KIND, { repoId, generationId })` and return `{ generation_id, status: 'queued' }` (route status 202); when enqueue throws → `failQueued(…, 'enqueue_failed')` and `AppError('onboarding_enqueue_failed', …, 503)` (AC-57); claim returned nothing → read the row: active lease → `202` with the ACTIVE `generation_id`; else `AppError('onboarding_cooldown', …, 429, { retry_after_seconds })` (AC-27/28, S5). 3. `routes.ts`: composition root as in conventions (store = `OnboardingRepository`, intel = `container.repoIntel`, manifests = `readContainedText` wrapper with `maxBytes: 32768`, head = `container.git`, model = `resolveFeatureModel` + `pickAvailableLLM`, tokens = `container.tokenizer`, cost = `estimateCost`, jobs = `container.jobs`, log = `app.log`), `container.jobs.register(ONBOARDING_JOB_KIND, p => runner.run(p))` at module load, `GET`/`POST /repos/:id/onboarding` with `IdParams` and the contracts as schemas; a response schema only for shapes without `.default()` (insight). 4. `app.ts`: after the reviews reaper call, inside its own try/catch, `await new OnboardingRepository(container.db).reapInterrupted()` and log the count (AC-56); non-fatal on error. 5. Own unit test with fake store and jobs for the 202/422/429/503 mapping.
- **Insights to read:** `server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422" — status mapping through `AppError`; › "A response schema with .default() rewrites the reply" — response schemas only when exact.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — authz boundary (workspace ownership), lifecycle API, security-critical `repository*`/routes.
- **Acceptance:**
  - [T20.A1] cmd: typecheck server
  - [T20.A2] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-26"
  - [T20.A3] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-27"
  - [T20.A4] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-28"
  - [T20.A5] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-29"
  - [T20.A6] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-56"
  - [T20.A7] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-57"
  - [T20.A8] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-49"
  - [T20.A9] test: `server/test/onboarding-lifecycle.it.test.ts` :: "AC-30"
  - [T20.A10] grep: `Schema\.parse\(|\.parse\(req\.` in `server/src/modules/onboarding/routes.ts` expect 0
  - [T20.A11] grep: `db\.|drizzle` in `server/src/modules/onboarding/routes.ts` expect 0
  - [T20.A12] semantic: GET and POST return 404 and write nothing for a repo of another workspace or a random UUID (risk: high)
  - [T20.A13] semantic: two concurrent POSTs enqueue exactly one job and return the same `generation_id` (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-service.test.ts` in `server`; the locked `.it` tests run at the wave gate.

### T21 — `OnboardingView` and the page
- **Track:** ui · **Wave:** 4 · **Depends on:** T12, T13, T17, T19
- **Goal:** Compose the page: title, subtitle, Regenerate (with cooldown seconds), Share link, section nav, five cards, all states of the matrix, polling.
- **Covers:** AC-37, AC-39, AC-40, AC-43, AC-44, AC-45, AC-46, AC-47, AC-48, AC-54, AC-55, AC-66
- **Files owned:** create: `client/src/app/repos/[repoId]/onboarding/page.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/styles.ts`, `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/useCountdown.ts` · modify: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.tsx` · unit tests (free): `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/useCountdown.test.ts`
- **Read-only context:** `client/src/app/repos/[repoId]/conventions/page.tsx:1-14`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:17-70`, `client/src/lib/repo-context.tsx` (`useActiveRepo`), `client/src/components/repo-not-found/RepoNotFound.tsx`, `client/src/lib/hooks/repo-intel.ts:29-52`
- **Steps:** 1. `page.tsx`: server shell with `generateMetadata` from `meta.onboardingTour`, reads the `repoId` route param the way sibling pages do and renders `OnboardingView`. 2. `OnboardingView`: `useOnboarding`; title `Onboarding for <repo name>` from `useActiveRepo`; status mapping per the spec's UI field mapping (tour content/metadata from `tour`, `status`/`error` from `latest_generation`, "never" = both `null`). 3. Regenerate: disabled with `onboarding.regenerating` while `queued|running`; disabled with the remaining seconds while a cooldown applies (initial seconds from GET `cooldown_retry_after_seconds` or the `ApiError` code `onboarding_cooldown` with `details.retry_after_seconds`; `useCountdown` derives from a deadline timestamp, not a decrementing counter); otherwise enabled. `never` → Generate CTA instead of sections, with the `indexNotReady` hint driven by `useRepoIntelStatus` (S14). 4. Share link copies `<origin>/repos/<repoId>/onboarding` with no query/hash, shows a confirmation, makes no server call, `copyFailed` on rejection. 5. States: skeleton while loading; `loadError` with Retry on error/5xx; `RepoNotFound` on 404; `notCloned` with the Resync action (hook per S14) on `ApiError.code === "repo_not_cloned"`; stale badge; failed banner with the error code message and the previous tour; coverage line via `CoverageLine`. 6. Polling and stopping are handled by `useOnboarding`; after a terminal status the new tour renders. 7. Keyboard order: nav, Regenerate, Share, cards.
- **Insights to read:** `client/INSIGHTS.md` › "page.tsx is a server shell; the screen is a client *View"; › "Don't toast mutation errors in components"; › "Awaiting mutateAsync in a click handler without catch" — use `mutate` with callbacks or catch; › "Match the design mock's interaction, not only its layout" — reproduce the nav/scroll behaviour of the design (title-level).
- **Skills:** `frontend-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T21.A1] cmd: typecheck client
  - [T21.A2] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-37"
  - [T21.A3] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-44"
  - [T21.A4] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-47"
  - [T21.A5] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.test.tsx` :: "AC-48"
  - [T21.A6] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-39"
  - [T21.A7] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-43"
  - [T21.A8] test: `client/src/app/repos/[repoId]/onboarding/_components/OnboardingView/OnboardingView.actions.test.tsx` :: "AC-55"
  - [T21.A9] grep: `from "@devdigest/shared"` in `client/src/app/repos/[repoId]/onboarding/**/*.tsx` expect 0
  - [T21.A10] semantic: while the status is `queued` or `running` the page polls every 2 s and stops at a terminal status or on unmount (risk: normal)
- **Verify (local, targeted):** `pnpm typecheck` in `client`; `pnpm exec vitest run "src/app/repos/\[repoId\]/onboarding"`.

## Coverage matrix
| AC / requirement | Task(s) | Locked test file |
|---|---|---|
| AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-61, AC-62 | T6 (+T8 for AC-5/AC-7, T16 for AC-62, T9 for the AC-3 prompt side) | `onboarding-facts.test.ts` (AC-62 also `onboarding-tour.test.ts`) |
| AC-8, AC-10, AC-11 | T8 | `onboarding-ranking.test.ts` |
| AC-9 | T7 | `onboarding-ranking.test.ts` |
| AC-12, AC-24, AC-31, AC-34, AC-58, AC-65 | T18 (+T20 for AC-31 routing) | `onboarding-generate.it.test.ts` |
| AC-13, AC-50, AC-63 | T9 (+T18 wiring) | `onboarding-prompt.test.ts` |
| AC-14 | T9 (schema created in T3) | `onboarding-grounding.test.ts` |
| AC-15, AC-16, AC-17, AC-19, AC-64 | T15 (+T16 for AC-19 section status) | `onboarding-grounding.test.ts` |
| AC-18 | T8 | `onboarding-diagram.test.ts` |
| AC-20, AC-21, AC-22, AC-23 | T16 (+T10 error classes, T18 wiring) | `onboarding-tour.test.ts`, `onboarding-generate.it.test.ts` |
| AC-25 | T11 (SQL), T18 | `onboarding-generate.it.test.ts` |
| AC-26, AC-27, AC-28, AC-29, AC-32, AC-33, AC-56, AC-57 | T11, T10, T20 (+T18 for the handler side of AC-32/33) | `onboarding-lifecycle.it.test.ts` |
| AC-30, AC-36 | T20, T10 | `onboarding-lifecycle.it.test.ts`, `onboarding-tour.test.ts` |
| AC-35 | T1 | `onboarding-contract.test.ts`, `client/src/test/onboarding-contract.test.ts` |
| AC-49, AC-51, AC-52, AC-53 | T20, T18, T6 | `onboarding-lifecycle.it.test.ts`, `onboarding-security.it.test.ts` |
| AC-59, AC-60 | T5, T15 | `onboarding-redact.test.ts`, `onboarding-security.it.test.ts` |
| AC-37, AC-44, AC-45, AC-46, AC-47, AC-48, AC-66 | T21 (+T12, T17, T19) | `OnboardingView.test.tsx` |
| AC-38 | T14 | `helpers.onboarding.test.ts` |
| AC-39, AC-40, AC-41, AC-42, AC-43, AC-54, AC-55 | T17, T19, T21, T13 | `OnboardingView.actions.test.tsx` |
| NFR-1 | T18 | `onboarding-latency.it.test.ts` |
| NFR-2 (budget), NFR-3 (bounds) | T9, T6, T8, T18 | `onboarding-prompt.test.ts`, `onboarding-facts.test.ts`, `onboarding-ranking.test.ts` |
| NFR-4 determinism | T6, T8 (AC-7) | `onboarding-facts.test.ts` |
| NFR-5 a11y, NFR-6 i18n | T17, T21, T13 | `OnboardingView.actions.test.tsx` (AC-55); contrast via CSS variables (T17.A7 grep) |
| NFR-7 observability | T18 (AC-53) | `onboarding-security.it.test.ts` |
| NFR-8 compatibility, NFR-9 storage | T1, T2 (`json` ≤ 256 KiB is bounded by the AC-14 limits; no extra code) | contract tests |
| Invariants 1-12 | layering and no-fs/no-pipeline greps (T3.A5-A6, T6.A7, T20.A10-A11); facade only (T7); single-statement writes (T11.A5); reaper (T20); `currentHead` only (T18, T3.A5) | — |
| EC-1..EC-38 | each EC is named in the Covers column of exactly the locked file that proves it | all |

## Risks
- Unbounded work before the LLM call (≤40 reads, up to 5,000 ranked rows, edges) could delay the terminal write — mitigation: D7 caps the LLM deadline against the 115 s handler guard; the NFR-1 benchmark measures the phase.
- Strict JSON-schema mode makes any over-long model string fail the whole output (`llm_schema`, skeleton), since AC-12 forbids a repair re-prompt — mitigation: bounds stay as the spec states; the prompt states the limits; quality is checked manually. A truncate-on-overflow would need a spec change.
- Classification of `llm_schema` relies on the adapter's `ExternalServiceError.details.raw` shape (verified only for the OpenAI adapter) — mitigation: unit tests for both shapes; unknown shapes fall back to `llm_error`.
- NFR-1 p95 numbers are CI-runner dependent and can flake — mitigation: a locked integration benchmark with the spec's thresholds; the user decides whether it gates.
- The 15% token margin approximates other providers' tokenizers; the counted schema JSON is the OpenAI `zodResponseFormat` form — mitigation: accepted by AC-13.
- Single API instance assumption for the boot reaper (same as the reviews reaper, `app.ts:79-80`) — mitigation: documented; lease expiry still recovers rows on multiple instances.
- T7 edits existing repo-intel files that carry uncommitted changes in the working tree — mitigation: additive edits only; existing methods untouched (T7.A4).
- Worst case 4 provider requests × ≤30k tokens (spec Q-A option a) — accepted by the spec.

## Spec gaps
All defaults below are **pending user confirmation**. The plan is written against them but none is treated as decided; if the user answers differently the affected tasks are named for re-planning.

| # | Gap | Spec reference | Plan default (pending user confirmation) | Affects |
|---|---|---|---|---|
| S1 | Contradiction: Dependencies §3 says "three additive read methods"; invariant 10 lists four reads (coverage, ranked, edges, facts) and AC-9 names `getIndexCoverage`. | Dependencies §3; invariant 10; AC-9 | `getIndexCoverage` plus one `getOnboardingSnapshot` in a single REPEATABLE READ transaction (D1). | T3, T7, T18 |
| S2 | Infeasible as worded: AC-50 says "shared injection guard" and `<untrusted path="…">`, but `INJECTION_GUARD` is not exported and must not change (invariant 5; `reviewer-core/AGENTS.md`), and `wrapUntrusted` emits `source=`. | AC-50; invariant 5 | Module-local `ONBOARDING_INJECTION_GUARD` and `untrustedBlock` (D6). | T9 |
| S3 | Arithmetic: AC-1 allows 21 fixed files plus up to 20 workspace `package.json` (41) but AC-4 caps reads at 40. Does "read" mean attempted or successful? | AC-1, AC-4, AC-5, NFR-3 | The cap counts successful reads; a 41st existing file is not read and `packages_included` reflects it. | T6 |
| S4 | Ambiguity: AC-13 sheds "whole excerpts, lowest-score file first", but excerpts come from manifests that have no rank score; which manifests are excerpted is not stated. | AC-13 | Every read manifest except `.env.example` is excerpted (≤3 KiB, redacted). Shed order: workspace `package.json` by ascending package score, then `README.md`, `Dockerfile`, version files, compose files, `Makefile`/`justfile`, config JSONs, root `package.json` last. | T9 |
| S5 | Underspecified: AC-28 requires `retry_after_seconds` but `ApiErrorBody` has only `code`, `message`, `details`. | AC-28; `contracts/platform.ts:283-290` | `error.details = { retry_after_seconds }`. | T20, T21 |
| S6 | Missing code: AC-31 requires a short code for any handler error, but no code exists for an unexpected failure. | AC-22, AC-24, AC-31, AC-56, AC-57 | Add `internal_error` to `OnboardingErrorCode`. | T1, T18 |
| S7 | Missing vocabulary and a timing hole: section reasons for no index row, `repo_too_large` and `partial` are only given as `index_<status>`; AC-46 tests "the reason is `repo_too_large`" but AC-23's coverage has no key for it. Also AC-12/65's 90 s starts at the call, so the 120 s hard stop of AC-33 is not guaranteed when the deterministic phase is slow. | AC-20, AC-23, AC-33, AC-46, AC-65 | Reasons `index_partial|index_degraded|index_failed|index_no_data|index_repo_too_large|flag_off|no_run_facts|llm_failed|ungrounded`; additive nullable `coverage.index_reason`; LLM deadline `min(90 s, 115 s − elapsed)` (D7). | T1, T13, T16, T18 |
| S8 | Contradiction: AC-25(b) writes the tour when none exists, but AC-24 and the state matrix say `no_facts` leaves any stored tour untouched ("banner only"). | AC-24, AC-25, State matrix | AC-24 wins: `no_facts` never writes the tour group. | T11, T18 |
| S9 | Ambiguity: AC-18 "at most 12 nodes … rest merged into `other`" with ids `n0..n11`. | AC-18 | `other` counts as one of the 12. | T8 |
| S10 | Unverified: the `llm_schema` vs `llm_error` split depends on adapter error shapes (OpenAI verified, Anthropic not read). | AC-22 | Detect by `ExternalServiceError.details.raw`; anything else is `llm_error`. | T10 |
| S11 | Underspecified: how to extract script targets named by a manifest field for the critical set. | AC-11 | Whitespace tokens of a script value that exactly equal a ranked path (after stripping `./`); `main`/`bin` values likewise. | T8 |
| S12 | Ambiguity: the status of a section whose model content was all dropped (for example zero kept tasks). | AC-21 | `degraded`/`ungrounded` when items were proposed and none survived; `ok` with no items when none were proposed. | T16 |
| S13 | Ambiguity: AC-41 gives "Open" to critical-path rows only; AC-37 also names cited paths of first tasks; the reading path is not mentioned. | AC-37, AC-41 | Open/Copy path on critical-path rows and first-task paths; reading-path rows show plain text. | T19 |
| S14 | Possible dead end: AC-48's Resync action on `repo_not_cloned` and the spec's reuse list name `useResyncRepoIntel`, but `RepoIntelService.resyncRepo` returns `degraded/no_clone` when there is no clone (`repo-intel/service.ts:148-150`), so it cannot recover a not-cloned repo; the F002 Project Context view uses `useRefreshRepo` (`client/src/lib/hooks/core.ts`) in the same state (its behaviour is not verified here). Also `onboarding.indexNotReady` needs index knowledge that GET onboarding does not return before the first run. | AC-48; Today (reusable patterns) | Follow the spec: `useResyncRepoIntel` for the action, `useRepoIntelStatus` for the hint. | T21 |
| S15 | Verification: NFR-1's fixture (5,000 files, 20 packages, 40 manifests) sits awkwardly with S3, and p95 on a shared CI runner is not deterministic. | NFR-1, NFR-10 | Locked integration benchmark with the spec's thresholds. | T18 |
| S16 | Informational: `file_rank.hotness` is always 0 today, so `pagerank × (1 + hotness)` degenerates to PageRank, as AC-9 and EC-16 expect. | AC-8, AC-9 | Implemented as written. | T8 |

Questions most worth an answer before approving the plan: S1, S3, S5, S14.

## Follow-ups
- e2e smoke flow (`e2e/`, deterministic flow, seeded repo with index rows, mock LLM; exercises AC-37, AC-38); never a spec AC.
- Manual quality check on a real repo with a real provider key (spec Verification, not an AC).
- Docs via `doc-writer` after green: `server/README.md` API map (the two routes), `client/README.md` route map, `docs/agent-prompts/README.md` if the prompt list changes (the replaced `onboarding.system.md`), `server/src/modules/repo-intel/README.md` (the new facade reads). Never edit specs.
- Separate follow-up already named by the spec: workspace-ownership checks on `GET /repos/:id/index-state` and `POST /repos/:id/resync`.
- Main session: run `scripts/agent/plan_lint.py specs/onboarding-generator`; Arch plan review (`architecture-reviewer`, plan mode) is required before approval.

## Proposed extras (not planned)
- An additive `transportRetries` option on `StructuredRequest` (spec Q-A option b) to bound a generation to exactly one provider request.
- A `g`-key shortcut for the Onboarding Tour nav item.
- Cosmetic: update the old `Onboarding` mentions in the `vendor/shared/index.ts` header comments (both copies).

## Open questions / assumptions
- Execution mode — default assumed: single-agent; `/run-plan mode:multi` is possible without file-ownership conflicts.
- S1-S16 above are all pending user confirmation; S1, S3, S5 and S14 are the ones most worth answering first.
- The generated migration file name is produced by `pnpm db:generate`; it is the next number after `0015` — default assumed: one new migration.
