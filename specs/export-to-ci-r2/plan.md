# Plan: Export to CI (worktree B: engine, runner, routes, CI Runs page, agent CI tab)
Plan for: export-to-ci-r2
Spec: specs/export-to-ci-r2/spec.md
Created: 2026-12-18
Status: approved
Mode: standard
Execution: single-agent — (a) two independent tracks held (backend `server/`, ui `client/`, disjoint files after Wave 0); (b) more than 6 tasks held (37); (c) "wall-clock matters more than tokens" NOT established by the user, and every extra agent re-pays a ~36k-token spec. Mixed criteria resolve to the default: one ordered task list, one implementer per track (implementer-backend, implementer-ui), related tasks batched. The ui track may run in parallel with the backend track after T14 because its files are disjoint; that is still one implementer per track, not a file-ownership split. Switch to multi-agent only on the user's explicit request (Open questions #1).
Arch plan review: required — the plan adds a new module (`server/src/modules/ci/` incl. `ci/runner/`), extends Zod contracts and the `GitHubClient` port in both `vendor/shared` copies, adds a migration (`server/src/db/migrations/**`) and repository files (both security-critical per `scripts/agent/security-critical.json`), spans 2 packages (server, client) and, per Decision D3, deliberately does NOT import a `reviews` repository function (ci-local query instead).

## Goal
Deliver M6 "Export to CI" inside worktree B: a `ci` server module that generates a deterministic, path-validated export snapshot (manifest, skills, empty memory, bundled runner, workflow), installs it through one non-force commit on `devdigest/ci` plus a PR (or a ZIP), tracks installation lifecycle, and pulls CI results back idempotently as `agent_runs` (`source='ci'`) + 1:1 `ci_runs`. A self-contained Node 22 runner reviews the PR from base-commit config with reviewer-core single-pass and exits per the R8 matrix. The client gets the agent CI tab, the four-step Export Wizard and the CI Runs page.

## Non-goals
- Everything in spec §Non-goals, in particular: no change to `server/src/modules/reviews/**`, `server/src/modules/pulls/**`, `server/src/modules/skills/**` or the multi-agent run service / PR feed (no imports of `reviews` internals; ci-local read-only query, Decision D3).
- No `agent_runs` column change; no destructive migration; legacy `ci_runs.findings_count|cost_usd|status|source` are never written.
- No engine change in `reviewer-core/` (consumed through `reviewer-core/src/index.ts` only).
- AC-92 is not implemented or marked passed here: `blocked (ID-3)` (T37).
- ID-4 repository prerequisites are user configuration, stated in UI text (AC-100) only.
- No e2e browser flow in this plan (Follow-ups).

## Requirements review
1. **Config fingerprint not recomputable from `exported_files`** — R1 stores `exported_files` as path → SHA-256, but AC-109 compares the artifact's `config_fingerprint` (R6 framing: path + NUL + byte length + NUL + bytes) with "the fingerprint of the manifest and skills recorded in its `exported_files`"; that framing needs the bytes, not their hashes. — Assumption (Decision D5): the installation additionally stores a nullable `config_fingerprint` computed at export time over the exported manifest and skill files with the R6 framing; AC-109 compares against it. Additive column, no spec behaviour change.
2. **ZIP `obsolete_paths` transport** — AC-106 says the ZIP "response shall list `obsolete_paths`", but the ZIP route returns `application/zip`. — Assumption (D6): `CiExportPreview` gains `obsolete_paths: string[]` (the Install step shows them) and the ZIP response repeats them in header `X-DevDigest-Obsolete-Paths` (JSON array). No ZIP entry is added (the snapshot and fingerprint stay identical, AC-41).
3. **`GET /agents/:id/ci` shape** — R2 lists "`CiInstallation[]` (extended) + `CiRun[]`" for one route. — Assumption (D7): NEW contract `AgentCiOverview { installations: CiInstallation[], runs: CiRun[] }`.
4. **`GET /ci/runs` cursor** — R2 says cursor-paginated `CiRun[]` without a cursor field. — Assumption (D8): keyset pagination with query `before=<ran_at>|<agent_run_id>` built by the client from the last row; response stays `CiRun[]` (50 per page). No envelope contract.
5. **PR number for AC-43 / AC-37** — the port's `openPullRequest` and `findOpenPr` return only `{ url }` (`server/src/vendor/shared/adapters.ts:157,165`). — Assumption (D4): additive optional `number` in both return types (existing callers unaffected) plus the new port methods of T12.
6. **`loadPromptSkills` location** — spec cites the call site `run-executor.ts:218`; the function is `server/src/modules/reviews/repository/skill.repo.ts:14`. Importing another module's repository crosses a module boundary; changing `reviews/**` is a non-goal. — Decision (D3, revised after Arch plan review F1 CRITICAL): no import of `reviews` internals; a read-only `ci/repository/prompt-skills.repo.ts` query with the same filter and order, reusing `isSkillFlagged` / `effectiveSkillSafety` from reviewer-core (precedent `project-context/repository.ts` `promptSkillsOf`), guarded by a parity test.
7. **Bootstrap and artifact-less runs are unattributable** — a bootstrap run (installation PR, no runner at base) concludes `success` without an artifact, so AC-75 stores it `skipped/artifact_missing`, and AC-109 cannot attribute any artifact-less, expired or invalid run (no slug, no fingerprint) → `unattributed`, `agent_id=null`; such runs show on the CI Runs page but never on the agent CI tab (AC-89). — Labelled consequence, accepted as spec behaviour; Open question #3 asks whether to use the single non-`replaced` installation of the repository as a fallback (default: no, follow AC-109 literally).
8. **`agent_runs` NOT NULL columns vs unattributed runs** — AC-74 requires `agent_id=null` and R1 a `workspace_id`; this plan did not read `server/src/db/schema/runs.ts` beyond the spec's citations. — T12 step 1 verifies that every NOT NULL column of `agent_runs` can be filled for an unattributed run (workspace from the installation's repo); otherwise T12 stops with `NEEDS_CONTEXT` (agent_runs must stay unchanged).
9. **NFR-8 (accessibility) and NFR-10 (observability) have no AC id or Verification row.** — Covered by name in T32 (NFR-8, render test assertions on `aria-disabled`, Esc, focus) and T27 (NFR-10, log assertion in a unit test); flagged as a spec gap, not fixed.
10. **AC-69 end-to-end** — Verification row is "unit + manual"; the real Actions smoke stays manual → Follow-ups.
11. **AC-92** — blocked by ID-3 by the spec itself; listed here, handled by T37.
12. **Concurrency scope of AC-40 / AC-80** — spec does not say whether the lock is per process or per DB. — Assumption (D9): in-process lock (local-first, single API process); documented as a residual risk for multi-process deployments.

## Decisions
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | Execution mode | single-agent / multi-agent | single-agent, 2 implementers by track | cheaper context; ui track can still overlap after T14 | Step 2 criteria above |
| D2 | Module layout | flat lite files / `service/` + `repository/` dirs | `ci/routes.ts`, `ci/service/*.ts`, `ci/repository/*.ts`, `ci/runner/*.ts` (several files per layer, so directories) | more files, but each with one test cycle; arch review confirms | onion-architecture lite rule (implementer loads it) |
| D3 | Prompt-skill set for export (AC-13) | import `loadPromptSkills` / own read-only query in `ci/repository` / change reviews module | own read-only query `ci/repository/prompt-skills.repo.ts` (same filter and order; safety logic reused from reviewer-core; parity test against `loadPromptSkills` for EC-19 / AC-13) | importing `reviews/repository/skill.repo.ts:14` is another module's internals taking a raw `Db` (Arch review F1 CRITICAL); no existing public interface exists; changing reviews is a non-goal; only the SELECT is local, the flagging rule is shared | spec R3.2, Non-goals, `server/AGENTS.md` |
| D4 | PR number from port | parse URL / additive `number` field | additive optional `number` on `openPullRequest` / `findOpenPr` results | touches `adapters.ts` in both copies (Wave 0 only) | `adapters.ts:157,165` |
| D5 | AC-109 config fingerprint source | recompute from file hashes (impossible) / store at export | NEW nullable `ci_installations.config_fingerprint` | one extra column | Requirements review #1 |
| D6 | ZIP `obsolete_paths` | header / extra ZIP entry / preview field | preview field + `X-DevDigest-Obsolete-Paths` header | header size bounded by snapshot path count | Requirements review #2 |
| D7 | `GET /agents/:id/ci` | two routes / envelope | NEW `AgentCiOverview` envelope | one new contract | Requirements review #3 |
| D8 | `GET /ci/runs` pagination | envelope with `next_cursor` / keyset `before` | keyset `before=<ran_at>|<id>`, response `CiRun[]` | client derives cursor; stable with `(ran_at desc, id desc)` index | Requirements review #4 |
| D9 | Export / sync locks | in-process map / Postgres advisory lock | in-process `Map` keyed by repo (export) and workspace (sync) | single-process only (local-first) | spec Scope "local studio" |
| D10 | ZIP library | `fflate` / `jszip` / `adm-zip` / `yauzl`+`yazl` | `fflate@0.8.4` exact pin (T7, user-confirmed conditionally: advisories re-checked before install; STOP if GHSA-3xf2 touches the used code path or memory bounds cannot be enforced during inflation) | pure JS, no deps, MIT, streaming `Unzip`/`UnzipInflate`; the output cap is a byte counter in `ondata` + `terminate()`, proven by T24/T26 tests (not a documented library feature) | spec ID-2, PV-7 |
| D11 | YAML parser | `yaml` (eemeli) / `js-yaml` | `yaml` v2 as direct runtime dep (pending T7) | ISC, no deps, typed; transitive copy not reused (ID-2) | spec ID-2 |
| D12 | Runner bundle production | build on each request / once per server start, cached in memory / build script output committed | once per server start (lazy, first preview), cached; `esbuild` stays devDependency, so `pnpm build` must produce the bundle at build stage for prod | dev: built lazily via esbuild API; prod (`pnpm build`) emits `dist/ci-runner/agent-runner.mjs` read at start; T19 decides the exact hook, both paths tested | NFR-1, ID-2 |
| D13 | Runner GitHub access | new fetch client / existing `GitHubClient` Octokit impl inlined in bundle | existing `server/src/adapters/github/octokit.ts` (spec R5.5) | bundle size (≤ 5 MiB, AC-19 test checks); T2 verifies the adapter has no server-only imports (DB, config) | spec R5.5 |
| D14 | `NATIVE_EVENT_UNAVAILABLE` allowlist | candidates / empty | EMPTY constant (T1/PV-1 confirmed: the docs list no 422 message string; every 422 → `publish_status=failed`) | AC-64 tested with a test-injected allowlist only | spec R7, PV-1 |

## Global constraints
- Composition (Arch review F4): `ci/routes.ts` is the module composition root and the only place that builds `new Service({ repo, github, ... })`; services take a deps object of ports, never the `Container`, `Db` or Drizzle.
- Port additions (F5): every `GitHubClient` implementer and fake in `server/` and `mcp/` must still typecheck after the additive methods and `PrDetail.base_sha`; T12 confirms the client contract copy is covered by `check-contracts.sh`.
- Client (Arch review note): hooks in `client/src/lib/hooks/ci.ts` use type-only imports from `@devdigest/shared`; `agents/` never imports from `ci-runs/_components`.
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0 (T12). This includes `adapters.ts` if mirrored. `mcp` typecheck must stay green (NFR-6).
- Commands run from inside the package dir (pnpm: server, client; npm: reviewer-core, mcp), always prefixed `scripts/agent/with-env.sh` (run brief).
- Docker is down in this run: `*.it.test.ts` lanes are reported **SKIPPED, never PASS**; the final gate T35 needs Docker for the integration lane.
- Migration: additive and nullable only, generated with `pnpm db:generate` (never hand-edit applied migrations); `agent_runs` unchanged.
- Reuse: `slugify` (`reviewer-core/src/index.ts:113`), `OpenRouterProvider` (`reviewer-core/src/index.ts:110`), reviewer-core review / `toReviewPayload` / `gateTriggered` / `countBlockers` / `wrapUntrusted` / `INJECTION_GUARD` through `reviewer-core/src/index.ts` only; existing `GitHubClient.getPullRequest`, `postReview`, `commitFiles` unchanged; `@devdigest/ui` kit; existing `ci.json` strings.
- Secrets: never read or stored by the server; PAT via `LocalSecretsProvider` only; no secret in logs, rows, files, ZIP, artifact, review body (NFR-4).
- Determinism (NFR-5): stable ordering, `\n` endings, no timestamps in generated files.
- Locked tests (T14) are never in any implementer's Files owned; a locked test that looks wrong → `NEEDS_CONTEXT`, change only with the user's approval.
- Mocks: GitHub only through `server/src/adapters/mocks.ts` (deterministic, records calls); LLM only through a fake provider (counts attempts and HTTP tries); no real keys or network in any test.

## Migration strategy (T12)
Additive, nullable, one generated migration (`server/src/db/migrations/0018_*.sql`, name from `pnpm db:generate`):
- `ci_installations` ADD: `workspace_id` (uuid FK workspaces, backfilled `UPDATE … FROM agents`), `repo_github_id` bigint, `base_branch`, `branch` (default `devdigest/ci`), `status` text, `pr_number` int, `pr_url`, `last_commit_sha`, `options` jsonb (`triggers`, `post_as`, `target`), `workflow_yaml` text, `agent_version` int, `agent_slug` text, `workflow_format_version` int, `exported_fingerprint`, `applied_fingerprint`, `config_fingerprint` (D5), `exported_files` jsonb (path → sha256), `applied_commit_sha`, `activated_at`, `superseded_at`, `last_sync_at`, `sync_cursor` (timestamptz), `last_sync_error_code`, `last_sync_error_at`, `error_code`. Partial unique index (`workspace_id`, `repo`) WHERE `status <> 'replaced'` (rows with legacy NULL status are outside it and ignored by the service). Existing `agent_id … ON DELETE CASCADE` unchanged.
- `ci_runs` ADD: `agent_run_id` uuid UNIQUE FK `agent_runs(id)` ON DELETE CASCADE, `repo_full_name`, `repo_github_id` bigint, `workflow_run_id` bigint, `run_attempt` int, `head_sha`, `base_sha`, `execution_status`, `verdict`, `review_event`, `review_event_fallback` boolean, `publish_status`, `publish_error`, `error_code`, `artifact_schema_version` int, `config_fingerprint`, `attribution`, `agent_name`, `agent_slug`, `run_created_at` timestamptz. UNIQUE (`repo_github_id`, `workflow_run_id`, `run_attempt`); index (`ran_at` desc, `id` desc) for D8. `ci_installation_id` stays nullable `ON DELETE SET NULL` (`ci.ts:16-18`). Legacy columns kept, never written.
- Rollback: unregister the module; columns/indexes may stay (spec §Rollout).

## Interfaces
- Contracts in `contracts/eval-ci.ts` (both copies), all produced by T12: NEW `CiExecutionStatus`, `CiVerdict`, `CiInstallationStatus` (`pending_pr|manual|active|outdated|drifted|error|replaced`), `CiPostAs`/triggers reuse existing `CiExportInput` fields; NEW `CiPreflight`, `CiExportPreview` (`files: CiFile[]`, `fingerprint`, `workflow_format_version`, `obsolete_paths`), `CiUpdateResult`, `CiSyncStatus`, `AgentCiOverview` (D7); extended `CiExportInput` (+ nullable `workflow_yaml`, `expected_fingerprint`, `confirm_replace` default false, `confirm_branch_reuse` default false), extended `CiInstallation`, `CiRun`, `CiExport` (`pr_url` kept); redefined `CiResultArtifact` v1 with the R6 consistency refinement; `PrDetail.base_sha` additive. Consumed by T15–T33.
- `GitHubClient` port additions (`adapters.ts`, both copies), interface + mock + Octokit stubs in T12, implemented in T15: `commitFilesFastForward(repo, { branch, base, expectedHead: string | null, message, files, deletePaths }) → { status: 'ok', sha } | { status: 'branch_moved' | 'branch_exists' }` (ID-1); `getBranchHead(repo, branch) → sha | null`; `listBranchCommits(repo, { branch, since: sha }) → { sha, paths[] }[]`; `getFileContents(repo, path, ref) → { sha256, bytes } | null`; `getRepoAccess(repo) → { full_name, id, default_branch, owner_type: 'User'|'Organization', permissions }`; `getRepoSecretPresence(repo, name) → 'configured' | 'missing_404' | 'other'`; `listWorkflowRuns(repo, { workflowFile, createdFrom, page }) → { runs, rateLimit }`; `getWorkflowRunAttempt(repo, runId, attempt)`; `listRunArtifacts(repo, runId, attempt)`; `downloadArtifact(repo, artifactId, maxBytes) → Uint8Array`; `createIssueComment(repo, n, body)`; optional `number` on `openPullRequest` / `findOpenPr` results (D4). Exact signatures are fixed in T12 from T5/T8/T9 findings and copied into this section by the main session before T14.
- Server symbols (all NEW, stubbed in T12, `throw new Error('NOT_IMPLEMENTED')`):
  - `ci/service/snapshot.ts`: `sanitizeAgentSlug(name)`, `buildSnapshot(input) → { files: CiFile[]; fingerprint }`, `assertSafeSnapshotPaths(paths)` — T16.
  - `ci/service/workflow.ts`: `generateWorkflow(opts) → string`, `BOOTSTRAP_GUARD_SCRIPT`, `WORKFLOW_FORMAT_VERSION` — T16.
  - `ci/service/validate-workflow.ts`: `validateWorkflow(text) → { ok } | { ok: false; reason }` — T16.
  - `ci/runner/fingerprint.ts`: `fingerprintFiles(files: { path; bytes }[]) → string` — T16 (shared by runner and server).
  - `ci/service/preflight.ts`: `runPreflight(...)`, `providerSecretName(provider) → string | null` — T21.
  - `ci/service/preview.ts`: `previewExport(...)` — T21; `ci/service/export.ts`: `exportViaPr(...)` — T22; `ci/service/ownership.ts`: `computeObsoleteSet(...)`, `inspectBranch(...)` — T23; `ci/service/zip.ts`: `exportZip(...)` — T24; `ci/service/status.ts`: `evaluateInstallationStatus(...)`, `ci/service/update.ts`: `updateAgentInstallations(...)` — T25; `ci/service/artifact.ts`: `readArtifactZip(bytes) → Result`, `validateArtifact(...)`, `ci/service/attribution.ts`: `attributeRun(...)` — T26; `ci/service/sync.ts`: `startSync(...)`, `getSyncStatus(...)` — T27; `ci/service/read.ts`: `getAgentCiOverview(...)`, `listCiRuns(...)` — T28.
  - `ci/repository/installations.repo.ts`, `ci/repository/runs.repo.ts` (`insertCiRun(tx, …)` writes `agent_runs` + `ci_runs` in one transaction) — T20.
  - `ci/runner/main.ts` `runRunner(deps) → Promise<number>` (exit code; deps = env, fs reader, GitHub client, LLM factory, clock) and `ci/runner/entry.ts` (bundle entry, calls `process.exit`) — T17/T18; `ci/runner/bundle.ts` `getRunnerBundle() → Promise<string>` — T19.
  - `ci/routes.ts` registers every R2 route (thin; schemas from contracts) — T12, never edited later except by T12 owner revisions.
- Client symbols (NEW, stubbed in T13): `client/src/lib/hooks/ci.ts` hooks `useAgentCi`, `useCiPreflight`, `useCiPreview`, `useCiExport`, `useCiExportZip`, `useCiUpdate`, `useCiSync` (incl. 60 s visibility-aware polling), `useCiRuns` — T29; components `ExportWizard`, `CiTab`, `CiRunsView` render `null` in T13 — T31/T32/T33.

### Verified PV facts (T10 Research Gate, 2026-12-18; evidence: run 20261218-185740-d7df `artifacts/main/pv-report.md`)
Only confirmed facts; anything the docs do not state is listed as NOT STATED and handled fail-closed.
- **`NATIVE_EVENT_UNAVAILABLE` = empty allowlist** (PV-1). `postReview` does not catch; `withRetry` retries only 429/≥500, so a 422 reaches the runner as an Octokit `RequestError` (`.status`, `.response.data.message`). Every 422 → `publish_status=failed`, no COMMENT fallback (AC-64 is tested with a test-injected allowlist only). `postReview` gains an optional `commit_id` (the event head SHA; docs: "The SHA of the commit that needs a review").
- **Pinned actions, full 40-character commit SHAs** (PV-4, `git ls-remote`, lightweight tags):
  - `actions/checkout` v7.0.1 = `3d3c42e5aac5ba805825da76410c181273ba90b1`
  - `actions/setup-node` v7.2.0 = `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`
  - `actions/upload-artifact` v7.0.2 = `cf430e030ddbb5b0abf93d22962f4752f3646cd9`
- **Run/attempt endpoints** (PV-8): list runs (filter `created`, `per_page` ≤ 100, ≤ 1,000 results per search, order NOT STATED → sort client-side, use `created` ranges); `GET /repos/{o}/{r}/actions/runs/{run_id}/attempts/{attempt}` (`run_attempt`, `run_started_at`, `updated_at`, `conclusion`); `GET .../runs/{run_id}/artifacts` (`name` filter, no attempt field → association by artifact name `devdigest-result-<attempt>`); download = 302 with a 1-minute URL, 410/expired → `artifact_expired`; 403/429 honour `x-ratelimit-reset` / `retry-after` (transient, AC-111).
- **Revision identity** (PV-6, PV-9): head commit = `github.event.pull_request.head.sha`; `GITHUB_SHA` is the merge commit and is not used. `PrDetail.base_sha` is added. AC-105 stays as approved: head SHA **and** base SHA are compared strictly (event vs `getPullRequest`, and again after the diff is assembled); any difference or failure → `failed/pr_revision_changed`, `verdict=null`, no LLM call. Whether `base.sha` moves when the base branch advances is NOT STATED; a spurious rejection is an accepted conservative MVP residual risk (fail-closed, never `pass`). No PAT experiment is run.
- **Conservative fork detection** (AC-59, PV-6): a missing/null `head.repo`, or `head.repo.full_name` ≠ `base.repo.full_name` → `skipped/fork_pr`. Docs: secrets other than `GITHUB_TOKEN` are not passed to fork runs; the RR-1 premise (workflow file version used by `pull_request`) is NOT STATED and stays an accepted risk.
- **Diff completeness** (PV-2): files endpoint max 3000 files, `per_page` ≤ 100; `patch` omission and a truncation indicator are NOT STATED; binary diffs have no `patch`. T15 adds `base_sha` and pages files until `changed_files`, capped by the 100-file rule (>100 → `diff_too_large`; missing patch → `diff_unavailable`). Whether binary/rename-only files report `additions+deletions = 0` is NOT STATED: AC-97 fails closed.
- **Secret presence** (PV-5): `GET /repos/{o}/{r}/actions/secrets/{name}` returns metadata only; 200 → `configured`; 404 → `missing_404` (counted as missing only for user-owned repos); every other response → `other` → `unknown` (AC-27).
- **Upload step** (PV-3): `if-no-files-found` = `warn` (default) | `error` | `ignore`; `continue-on-error` makes the step conclusion success after a failure. That a failed `continue-on-error` step stays visibly marked is NOT STATED and is not relied on (R8b amended accordingly).
- **Dependency pins** (PV-7, T11): `fflate@0.8.4` and `yaml@2.9.1` as exact runtime pins, `esbuild` as a devDependency (version compatible with the existing transitive resolution; pinned in T11). `yaml` input ≤ 64 KiB, `RangeError` caught (AC-33). Untrusted artifact zips (AC-77, AC-103): compressed size ≤ 1 MiB before parsing; archive structure validated (end-of-central-directory entry count, exactly one allowed entry `devdigest-result.json`, no nested path); streaming bounded decompression stopped at 64 KiB with the cap enforced while inflating, not after allocation; never `unzipSync` on untrusted bytes; no filesystem extraction.
- **Final port signatures:** the signatures listed above stand as final, with these PV refinements: `getPullRequest` → `PrDetail` incl. `base_sha`; `getWorkflowRunAttempt(repo, runId, attempt) → { run_attempt, run_started_at, updated_at, status, conclusion }`; `listRunArtifacts(repo, runId, attempt)` returns the artifacts named `devdigest-result-<attempt>`; `downloadArtifact` throws a typed `artifact_expired` error on 410/expired and `artifact_too_large` above `maxBytes`; `getRepoSecretPresence` as above; `postReview` payload gains optional `commit_id`.

## Locked acceptance tests
Written by `test-writer` in T14 after Wave 0, RED for the right reason (assertion or `NOT_IMPLEMENTED`), then locked (sha256). Every test name carries its AC id.
| Test file (NEW) | Covers (AC ids) | Lane | Needs stubs from |
|---|---|---|---|
| `server/src/modules/ci/contracts.test.ts` | AC-77 (schema part), AC-79 (schema part) | unit | T12 contracts |
| `server/src/modules/ci/service/snapshot.test.ts` | AC-11, AC-12, AC-14, AC-101 | unit | T12 |
| `server/src/modules/ci/service/workflow.test.ts` | AC-15, AC-16, AC-17, AC-18, AC-67 (upload step), AC-69 (guard run in temp dir), AC-99, AC-104 | unit | T12 |
| `server/src/modules/ci/service/validate-workflow.test.ts` | AC-33 | unit | T12 |
| `server/src/modules/ci/service/preflight.test.ts` | AC-27, AC-94 | unit | T12 + mock port |
| `server/src/modules/ci/service/artifact.test.ts` | AC-103, AC-77 (size caps) | unit | T12 |
| `server/src/modules/ci/runner/input.test.ts` | AC-56, AC-59, AC-60, AC-68, AC-97, AC-98, AC-105, AC-108 | unit | T12 runner stubs |
| `server/src/modules/ci/runner/run.test.ts` | AC-57, AC-58, AC-61, AC-62, AC-63, AC-64, AC-65, AC-66, AC-67, AC-96 | unit | T12 runner stubs |
| `server/src/modules/ci/runner/bundle.test.ts` | AC-19 | unit | T12 `getRunnerBundle` stub |
| `server/src/modules/ci/ci-export.it.test.ts` | AC-4, AC-5, AC-7, AC-8, AC-9, AC-13, AC-34, AC-35, AC-36, AC-37, AC-38, AC-39, AC-40, AC-102 | it | T12 routes + mock port |
| `server/src/modules/ci/ci-branch.it.test.ts` | AC-43, AC-44, AC-45, AC-46, AC-47, AC-106 (PR part), AC-107 | it | T12 |
| `server/src/modules/ci/ci-zip.it.test.ts` | AC-41, AC-42, AC-106 (ZIP part), AC-101 (route), AC-102 (ZIP) | it | T12 |
| `server/src/modules/ci/ci-status.it.test.ts` | AC-48, AC-50, AC-51, AC-52, AC-53, AC-55 | it | T12 |
| `server/src/modules/ci/ci-sync.it.test.ts` | AC-70, AC-71, AC-72, AC-73, AC-74, AC-75, AC-76, AC-77, AC-78, AC-79, AC-80, AC-81, AC-93, AC-95, AC-109, AC-110, AC-111 | it | T12 |
| `server/src/modules/ci/ci-read.it.test.ts` | AC-84 (data), AC-91, AC-112 | it | T12 |
| `client/src/lib/hooks/ci.test.ts` | AC-22, AC-83 | client | T13 |
| `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` | AC-1, AC-2, AC-3, AC-6, AC-10, AC-20, AC-21, AC-23, AC-24, AC-25, AC-26, AC-28, AC-29, AC-30, AC-32, AC-100 (+ NFR-8 assertions) | client | T13 |
| `client/src/app/agents/[id]/_components/ExportWizard/ci-strings.test.ts` | AC-31 | client | — |
| `client/src/app/agents/[id]/_components/AgentEditor/AgentEditor.ci-tab.test.tsx` | AC-86 | client | T13 |
| `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.test.tsx` | AC-37 (ui), AC-42 (ui), AC-49, AC-54, AC-55 (ui), AC-82 (tab), AC-87, AC-88, AC-89, AC-90 | client | T13 |
| `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.test.tsx` | AC-79 (ui), AC-82 (page), AC-84, AC-85, AC-112 (ui) | client | T13 |

## Waves (single-agent: ordered list; a task starts when its dependencies are done)
| Wave | Tasks | Depends on |
|---|---|---|
| R (research, independent of each other) | T1, T2, T3, T4, T5, T6, T7, T8, T9 | — |
| R-gate | T10 (PV gate, stop-and-report) | T1–T9 |
| D | T11 (dependencies) | T7, T10 |
| 0 | T12 (backend Wave 0), T13 (ui stubs) | T10, T11; T13 also T12 |
| RED | T14 (locked acceptance tests) | T12, T13 |
| 1 | T15, T16, T20, T29, T30 | T14 (+T11 for T16) |
| 2 | T17, T26, T28, T31, T32, T33 | T15 (T17); T20, T11 (T26); T20 (T28); T29, T30 (T31–T33) |
| 3 | T18 | T17 |
| 4 | T19 | T18, T11 |
| 5 | T21 | T15, T16, T19, T20 |
| 6 | T22 | T21 |
| 7 | T23 | T22 |
| 8 | T24, T25 | T23 |
| 9 | T27 | T15, T25, T26 |
| 10 | T34 (security audit) | T18, T22–T28 |
| 11 | T35 (regression + final gate) | all of T15–T34 |
| 12 | T36 (docs) | T35 |
| blocked | T37 (AC-92 / ID-3 hand-off) | ID-3, outside worktree B |

Vertical slices (each ends green on its own locked tests): S1 generation (T16 → T19 → T21: preview end-to-end), S2 PR install (T22 → T23), S3 ZIP (T24), S4 lifecycle (T25), S5 runner (T17 → T18 → T19), S6 ingest (T20 → T26 → T27 → T28), S7 ui (T29/T30 → T31, T32, T33).
Independent tasks (no cross-track dependency after T14): T15, T16, T20, T29, T30, T31, T32, T33. Blocked: T37 only. Gate-blocked: everything after T10 until the PV gate passes.

## Tasks

### T1 — PV-1: GitHub "native review event unavailable" messages
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm or reject each R7 allowlist candidate against official GitHub REST docs (pull review create) and, where available, a recorded real response; decide the content of `NATIVE_EVENT_UNAVAILABLE`.
- **Covers:** AC-64, AC-65 (input), EC-27, EC-41
- **Files owned:** none in the repo; report → run artifact dir `artifacts/researcher/<id>/pv-1.md`.
- **Read-only context:** `server/src/adapters/github/octokit.ts` (postReview and its error wrapping), `reviewer-core/src/output/to-review.ts:148-167`.
- **Steps:** 1. Find each candidate string verbatim in docs.github.com or GitHub community/changelog primary sources; record URL + quoted text. 2. Check how the real `postReview` surfaces HTTP status and `errors[]` (does `withRetry` / Octokit keep `response.data.errors`?). 3. Output: confirmed list (may be empty), and the error shape T18 must parse.
- **Insights to read:** `server/INSIGHTS.md` › grep `octokit|withRetry` titles — only matching entries.
- **Skills:** —
- **Risk:** normal — wrong strings only disable the fallback (safe default).
- **Acceptance:**
  - [T1.A1] semantic: report lists every candidate as confirmed (with primary-source URL and verbatim text) or unconfirmed; unconfirmed strings are excluded (risk: normal)
  - [T1.A2] semantic: report states whether `errors[].message` reaches the caller of `GitHubClient.postReview` unchanged (risk: normal)
- **Verify (local, targeted):** none (research).

### T2 — PV-2: diff completeness and the real `getPullRequest`
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Establish `changed_files`, list-files paging, the 3000-file cap, when `patch` is omitted (large, binary, rename-only) and whether such files report `additions + deletions = 0`, any truncation indicator, and exactly what `octokit.ts:70-124` returns; confirm the Octokit adapter can be bundled without server-only imports (D13).
- **Covers:** AC-97, AC-98, AC-105 (input), RR-8, EC-42, EC-43, EC-53
- **Files owned:** none; report `pv-2.md` in the run artifact dir.
- **Read-only context:** `server/src/adapters/github/octokit.ts:1-124`, `server/src/vendor/shared/adapters.ts` (`PrDetail`).
- **Steps:** 1. Official docs for `GET /repos/{o}/{r}/pulls/{n}` and `/files`. 2. Map each doc fact to the AC-97 completeness rule. 3. List imports of `octokit.ts` and flag any that pull DB/config/secrets into the bundle.
- **Insights to read:** — · **Skills:** —
- **Risk:** high — a binary file with non-zero additions and no patch would turn every such PR into `diff_unavailable`; a material contradiction with AC-97 → T10 stop.
- **Acceptance:**
  - [T2.A1] semantic: report answers each PV-2 sub-question with a primary-source URL and marks each as consistent / contradicting AC-97/AC-98/AC-105 (risk: high)
  - [T2.A2] semantic: report lists the import graph of `octokit.ts` and whether `getPullRequest`/`postReview` can run with only a token (risk: normal)
- **Verify:** none (research).

### T3 — PV-3: `actions/upload-artifact` failure semantics
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm `if-no-files-found` values (`warn|error|ignore`), the effect of `continue-on-error: true` on job conclusion and the visibility of the failed step, for the version pinned in T4.
- **Covers:** AC-104, R8b, EC-49
- **Files owned:** none; report `pv-3.md`.
- **Steps:** 1. Read `actions/upload-artifact` README for the pinned major and GitHub Actions workflow-syntax docs for `continue-on-error`. 2. State the job conclusion per R8b row.
- **Insights to read:** — · **Skills:** —
- **Risk:** normal
- **Acceptance:**
  - [T3.A1] semantic: report confirms or contradicts each R8b row with primary-source URLs (risk: normal)
- **Verify:** none.

### T4 — PV-4: commit SHAs to pin
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Pick the release tag and its full 40-hex commit SHA for `actions/checkout`, `actions/setup-node`, `actions/upload-artifact` (latest stable major compatible with Node 22 runners and the PV-3/PV-8 behaviour).
- **Covers:** AC-15, AC-99 (input)
- **Files owned:** none; report `pv-4.md` (tag, SHA, release URL per action). T16 writes them into `ci/service/workflow.ts` constants with the tag as a trailing comment.
- **Steps:** 1. Resolve each tag to its commit (not the tag object) from the official repo release page. 2. Note the major's `upload-artifact` name-collision rule for T8.
- **Insights to read:** — · **Skills:** `security` (supply-chain pinning)
- **Risk:** high — a wrong SHA breaks every exported workflow.
- **Acceptance:**
  - [T4.A1] semantic: three tag → 40-hex commit SHA pairs, each with the release URL, each SHA verified as a commit (not an annotated tag object) (risk: high)
- **Verify:** none.

### T5 — PV-5: secret-presence endpoint and owner type
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm `GET /repos/{o}/{r}/actions/secrets/{name}` responses (200/404/403), required PAT scopes/fine-grained permission, that it returns metadata only, and where `owner.type` (`User`/`Organization`) is read.
- **Covers:** AC-27, AC-5 (permission matrix input), EC-16, EC-17, RR-6
- **Files owned:** none; report `pv-5.md`.
- **Steps:** 1. Official docs for the secrets endpoint and `GET /repos/{o}/{r}` (`permissions`, `owner.type`). 2. Also list which permission fields prove each AC-5 capability (contents write, workflows write, PR create, actions read).
- **Insights to read:** — · **Skills:** `security`
- **Risk:** normal
- **Acceptance:**
  - [T5.A1] semantic: report maps each AC-5 capability and each AC-27 state to a documented response/field (risk: normal)
- **Verify:** none.

### T6 — PV-6: `pull_request` workflow source and fork restrictions
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm that for `pull_request` the workflow definition comes from the merge ref (RR-1), and the fork-PR restrictions on secrets and `GITHUB_TOKEN` (AC-59).
- **Covers:** AC-59, AC-100 (text input), RR-1, RR-3, EC-24
- **Files owned:** none; report `pv-6.md`.
- **Steps:** 1. GitHub docs "Events that trigger workflows › pull_request" and "Using secrets › forks". 2. State the exact head-vs-base repo comparison the runner must use from the event payload.
- **Insights to read:** — · **Skills:** `security`
- **Risk:** normal
- **Acceptance:**
  - [T6.A1] semantic: report confirms or contradicts RR-1 and the fork secret rule with URLs and names the event fields for the fork check (risk: normal)
- **Verify:** none.

### T7 — PV-7: ZIP and YAML library choice
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Choose exactly one ZIP runtime library (candidate `fflate`) and the YAML parser (candidate `yaml` v2) against: Node 22 compatibility, repo conventions, footprint, license, known vulnerabilities, maintenance; confirm the ZIP lib can write entries with exact bytes and inflate one entry in memory with a hard output cap (AC-103).
- **Covers:** AC-41, AC-77, AC-103 (input), NFR-11, ID-2
- **Files owned:** none; report `pv-7.md` (versions to pin).
- **Steps:** 1. npm registry metadata (license, deps count, last release), GitHub advisories. 2. Confirm the cap mechanism (streaming inflate with byte counter that aborts at 64 KiB).
- **Insights to read:** — · **Skills:** `security`
- **Risk:** normal
- **Acceptance:**
  - [T7.A1] semantic: one ZIP lib and one YAML lib chosen with version, license, deps, advisories, and the in-memory capped-inflate API named (risk: normal)
- **Verify:** none.

### T8 — PV-8: run-attempt semantics and artifact name per attempt
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm workflow-run list ordering and `created` filter, `run_attempt`/`updated_at` on re-run, the run-attempt endpoint, artifact association with attempts, `upload-artifact@v4` name conflict on re-run (decides `devdigest-result-<attempt>`), the 30-day re-run limit, pagination and rate-limit headers.
- **Covers:** AC-70, AC-72, AC-81, AC-110, AC-111 (input), R9, EC-31, EC-35, EC-56
- **Files owned:** none; report `pv-8.md` (endpoints + params T12/T15 use).
- **Steps:** 1. Official REST docs: list workflow runs for a workflow, get a workflow run attempt, list workflow run artifacts (attempt filter?), download artifact (302 redirect, expiry → 410). 2. Rate-limit doc (403/429 + `x-ratelimit-reset`, secondary limits `retry-after`).
- **Insights to read:** — · **Skills:** —
- **Risk:** high — if artifacts cannot be associated with an attempt, R9 identity changes → T10 stop.
- **Acceptance:**
  - [T8.A1] semantic: each PV-8 sub-question answered with a URL and marked consistent / contradicting R9 (risk: high)
- **Verify:** none.

### T9 — PV-9: revision identity and `commit_id`
- **Track:** research · **Wave:** R · **Depends on:** —
- **Goal:** Confirm `pull_request` event `pull_request.head.sha` / `base.sha` vs `pulls.get` `head.sha` / `base.sha` (does `base.sha` move when the base branch advances?), and `commit_id` on review creation and inline comments.
- **Covers:** AC-105, AC-56 (input), EC-52
- **Files owned:** none; report `pv-9.md`.
- **Steps:** 1. Event payload docs + pulls docs + reviews docs. 2. If `base.sha` in `pulls.get` can differ from the event while head is unchanged, quantify the false `pr_revision_changed` risk and report it as a potential material contradiction.
- **Insights to read:** — · **Skills:** —
- **Risk:** high — a moving base SHA would make AC-105 fail many runs.
- **Acceptance:**
  - [T9.A1] semantic: report states with URLs whether event and `pulls.get` base SHAs can diverge without a push to the PR, and how `commit_id` binds the review to H (risk: high)
- **Verify:** none.

### T10 — PV gate: consolidate and stop on material contradiction
- **Track:** research · **Wave:** R-gate · **Depends on:** T1–T9
- **Goal:** The main session reads the nine reports, copies the resolved facts (allowlist, SHAs, endpoints, lib versions, port signatures) into this plan's Interfaces / Decisions via the planner, and stops the pipeline if any PV materially contradicts the spec.
- **Covers:** AC-64, AC-65, AC-97, AC-98, AC-105 (gated by PV-1, PV-2, PV-9) and the PV-1..PV-9 gate (spec §Dependencies "IF a check contradicts this spec materially, THEN planning stops")
- **Files owned:** none (plan amendments go through implementation-planner; spec untouched).
- **Steps:** 1. For each report classify: consistent / minor (plan-level) / material (spec-level). 2. Material → STOP, report to the user with the PV id, the spec clause, the source, a proposed spec change; no implementation task starts. 3. Otherwise record the facts and release T11.
- **Insights to read:** — · **Skills:** —
- **Risk:** high — gate for every later task.
- **Acceptance:**
  - [T10.A1] semantic: a written gate verdict per PV (consistent / minor / material); any material item has stopped the run and been reported to the user (risk: high)
  - [T10.A2] semantic: Interfaces section lists the final port method signatures and the final `NATIVE_EVENT_UNAVAILABLE` content before T12 starts (risk: high)
- **Verify:** none.

### T11 — Dependency change (ID-2): esbuild (dev), YAML (runtime), ZIP (runtime)
- **Track:** backend · **Wave:** D · **Depends on:** T7, T10
- **Goal:** Add exactly three server dependencies chosen in T7 and update the lockfile without overwriting the user's local `package.json` changes.
- **Covers:** ID-2, PV-7 outcome; enables AC-19, AC-33, AC-41, AC-103
- **Files owned:** modify: `server/package.json`, `server/pnpm-lock.yaml`
- **Read-only context:** `server/AGENTS.md:28-29`.
- **Steps:** 1. `git ls-files -v server/package.json` (an `S` prefix = skip-worktree) and `git diff -- server/package.json` with the flag temporarily inspected; if local modifications exist, keep them and only add the three entries; if a merge is ambiguous → `NEEDS_CONTEXT`. 2. `pnpm add -D esbuild@<T7 version>` and `pnpm add yaml@<v> fflate@<v>` (versions pinned per T7) from `server/`. 3. Do not unset skip-worktree and do not commit `package.json` (repo rule); report the exact entries so the user can commit them. 4. No other dependency; no hand-made ZIP code anywhere.
- **Insights to read:** `server/INSIGHTS.md` › grep `skip-worktree|package.json` titles.
- **Skills:** `security` (supply chain)
- **Risk:** high — dependency + skip-worktree file.
- **Acceptance:**
  - [T11.A1] grep: `"esbuild"` in `server/package.json` expect =1
  - [T11.A2] grep: `"yaml"` in `server/package.json` expect =1
  - [T11.A3] grep: `"fflate"` in `server/package.json` expect =1
  - [T11.A4] cmd: typecheck server
  - [T11.A5] semantic: esbuild is under devDependencies, yaml and the ZIP lib under dependencies; pre-existing local edits of `server/package.json` are preserved (risk: high)
- **Verify:** `scripts/agent/with-env.sh pnpm typecheck` in `server/`.

### T12 — Wave 0 backend: contracts, migration, port interface, module and runner stubs
- **Track:** backend · **Wave:** 0 · **Depends on:** T10, T11
- **Goal:** Create every seam the locked tests import: contracts (both copies), additive migration, port interface + mock/Octokit stubs, the `ci` module skeleton with all routes registered, and runner stubs.
- **Covers:** R1, R2 (structure for every server AC), NFR-6
- **Files owned:** modify: `server/src/vendor/shared/contracts/eval-ci.ts`, `client/src/vendor/shared/contracts/eval-ci.ts`, `server/src/vendor/shared/adapters.ts` and its client copy if present, `server/src/db/schema/ci.ts`, `server/src/adapters/mocks.ts`, `server/src/adapters/github/octokit.ts` (stub methods only), `server/src/modules/index.ts` · create: `server/src/db/migrations/0018_*.sql` (+ drizzle meta), `server/src/modules/ci/routes.ts`, `server/src/modules/ci/service/snapshot.ts`, `server/src/modules/ci/service/workflow.ts`, `server/src/modules/ci/service/validate-workflow.ts`, `server/src/modules/ci/service/preflight.ts`, `server/src/modules/ci/service/preview.ts`, `server/src/modules/ci/service/export.ts`, `server/src/modules/ci/service/ownership.ts`, `server/src/modules/ci/service/zip.ts`, `server/src/modules/ci/service/status.ts`, `server/src/modules/ci/service/update.ts`, `server/src/modules/ci/service/artifact.ts`, `server/src/modules/ci/service/attribution.ts`, `server/src/modules/ci/service/sync.ts`, `server/src/modules/ci/service/read.ts`, `server/src/modules/ci/repository/installations.repo.ts`, `server/src/modules/ci/repository/runs.repo.ts`, `server/src/modules/ci/runner/main.ts`, `server/src/modules/ci/runner/entry.ts`, `server/src/modules/ci/runner/fingerprint.ts`, `server/src/modules/ci/runner/bundle.ts`, `server/src/modules/ci/runner/constants.ts`, `server/src/modules/ci/errors.ts` (error codes → HTTP status, built on `server/src/platform/errors.ts`) · unit tests (free): none
- **Read-only context:** `server/src/vendor/shared/contracts/eval-ci.ts:133-239`, `server/src/db/schema/ci.ts`, `server/src/db/schema/runs.ts`, `server/src/modules/agents/routes.ts` (route/plugin pattern), `server/src/platform/errors.ts`, `server/src/vendor/shared/adapters.ts:100-169`, T5/T8/T9 reports.
- **Steps:** 1. Verify Requirements review #8 (NOT NULL columns of `agent_runs`); stop if violated. 2. Contracts per Interfaces; keep `CiRunStatus`; explicit nulls; `CiResultArtifact` v1 with a refinement enforcing the R6 verdict/status/error_code rule; copy byte-identical to the client; run `scripts/check-contracts.sh`. 3. Schema columns + indexes per Migration strategy; `pnpm db:generate`; add the `workspace_id` backfill statement to the generated SQL only if drizzle cannot express it (document in the SQL comment). 4. Port interface additions + mock implementations that throw `NOT_IMPLEMENTED` + Octokit methods that throw `NOT_IMPLEMENTED`; additive `PrDetail.base_sha` (mock returns a fixed SHA; Octokit fills it in T15). 5. `ci/routes.ts`: every R2 route with Zod schemas, handlers delegating to stubbed services; register `ci` in `modules/index.ts`. 6. Runner stubs: `runRunner` throws `NOT_IMPLEMENTED`; `NATIVE_EVENT_UNAVAILABLE` = T10 result (empty unless confirmed). 7. `pnpm typecheck` in server and client; `npm run typecheck` in `mcp`.
- **Insights to read:** `server/INSIGHTS.md` › "Read run cost from agent_runs.cost_usd" and grep `migration|drizzle|contract` titles.
- **Skills:** `onion-architecture`, `postgresql-table-design`, `zod`, `security`
- **Risk:** high — contracts, migration, port, security-critical paths.
- **Acceptance:**
  - [T12.A1] cmd: typecheck server
  - [T12.A2] cmd: typecheck client
  - [T12.A3] cmd: typecheck mcp
  - [T12.A4] cmd: contracts
  - [T12.A5] file: `server/src/modules/ci/routes.ts` exists
  - [T12.A6] file: `server/src/modules/ci/runner/main.ts` exists
  - [T12.A7] grep: `ci,` in `server/src/modules/index.ts` expect >=1
  - [T12.A8] grep: `DROP|RENAME|ALTER COLUMN .* (TYPE|SET NOT NULL)` in `server/src/db/migrations/0018_*.sql` expect 0
  - [T12.A9] grep: `ALTER TABLE "agent_runs"` in `server/src/db/migrations/0018_*.sql` expect 0
  - [T12.A10] semantic: migration adds only nullable columns / indexes / FKs listed in Migration strategy, no column of `agent_runs` changes, partial unique index excludes `replaced` (risk: high)
- **Verify:** typecheck server, client, mcp; `scripts/check-contracts.sh`.

### T13 — Wave 0 ui: hook and component stubs
- **Track:** ui · **Wave:** 0 · **Depends on:** T12
- **Goal:** Stub every client symbol the locked tests import so they fail on assertions, not on imports.
- **Covers:** structure for AC-1..AC-3, AC-6, AC-10, AC-20..AC-32, AC-37, AC-42, AC-49, AC-54, AC-55, AC-79, AC-82..AC-90, AC-100, AC-112
- **Files owned:** create: `client/src/lib/hooks/ci.ts` (hooks returning a not-implemented error), `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.tsx`, `client/src/app/agents/[id]/_components/ExportWizard/index.ts`, `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.tsx`, `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/index.ts`, `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.tsx`, `client/src/app/ci-runs/_components/CiRunsView/index.ts` (each renders `null`)
- **Read-only context:** `client/src/app/agents/[id]/_components/AgentEditor/_components/ConfigTab/index.ts`, `client/src/lib/hooks/agents.ts`.
- **Insights to read:** `client/INSIGHTS.md` › grep `hooks|keys|AgentEditor` titles.
- **Skills:** `frontend-architecture`
- **Risk:** low
- **Acceptance:**
  - [T13.A1] cmd: typecheck client
  - [T13.A2] file: `client/src/lib/hooks/ci.ts` exists
  - [T13.A3] file: `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.tsx` exists
- **Verify:** typecheck client.

### T14 — RED: locked acceptance tests
- **Track:** test · **Wave:** RED · **Depends on:** T12, T13
- **Goal:** `test-writer` writes every file of "Locked acceptance tests", each test named with its AC id, all failing for the right reason; then they are locked (sha256).
- **Covers:** all ACs listed in the AC→test table except AC-92
- **Files owned:** create: the 21 test files of the Locked acceptance tests table (owned by test-writer, locked afterwards).
- **Read-only context:** spec Verification table, `server/src/adapters/mocks.ts`, `TESTING.md` §Conventions, existing `server/test/helpers/pg.ts` usage in another `*.it.test.ts`.
- **Steps:** 1. Deterministic GitHub mock: records every call (repo, ref, force flag, paths), scripted responses per test (403, 422 with/without allowlisted message — allowlist injected via runner deps, never via the production constant —, rate limit with reset header, 302/410 artifacts, pages). 2. Fake LLM provider: counts structured-output attempts and transport tries, captures prompts. 3. Sentinel secrets (`sk-SENTINEL-…`, `ghp_SENTINEL…`) for AC-58/AC-102 scans. 4. Fixed clock. 5. Run: unit lane RED; integration lane RED if Docker is available, else reported SKIPPED. 6. Lock.
- **Insights to read:** root `INSIGHTS.md` › grep `test-writer|locked` titles.
- **Skills:** `security` (sentinel scans)
- **Risk:** high — these tests are the contract of the whole plan.
- **Acceptance:**
  - [T14.A1] file: `server/src/modules/ci/ci-sync.it.test.ts` exists
  - [T14.A2] file: `server/src/modules/ci/runner/run.test.ts` exists
  - [T14.A3] file: `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` exists
  - [T14.A4] semantic: every AC except AC-92 appears in at least one test name; every test fails with an assertion or `NOT_IMPLEMENTED`, none with a missing import (risk: high)
- **Verify:** unit lane of server for `src/modules/ci`, client tests for the new files; integration lane only with Docker.

### T15 — GitHub adapter: Octokit + mock implementation of the port extension (incl. ID-1)
- **Track:** backend · **Wave:** 1 · **Depends on:** T14
- **Goal:** Implement every new port method in Octokit and the deterministic mock, `PrDetail.base_sha`, optional PR `number`; `commitFilesFastForward` uses `force: false`, creates the branch only when absent, applies deletions in the same tree, returns `branch_moved` / `branch_exists` on conflict.
- **Covers:** ID-1, AC-35, AC-36, AC-47 (mechanism), AC-27 (transport), AC-81 (rate-limit surfacing), AC-103 (download cap)
- **Files owned:** modify: `server/src/adapters/github/octokit.ts`, `server/src/adapters/mocks.ts` · unit tests (free): `server/src/adapters/github/octokit-ci.test.ts` (NEW)
- **Read-only context:** `server/src/adapters/github/octokit.ts:264-330` (existing `commitFiles`), T5/T8/T9 reports.
- **Steps:** 1. Unit-test each method against a stubbed Octokit (no network). 2. `commitFilesFastForward`: blobs → tree with `sha: null` entries for deletes → commit with parent = expectedHead → `updateRef` `force: false` (422 "not a fast forward" → `branch_moved`) or `createRef` (422 "Reference already exists" → `branch_exists`). 3. Never touch a ref other than the one passed; the caller always passes `devdigest/ci`. 4. Rate-limit errors surfaced as a typed error with `reset_at`. 5. `downloadArtifact` aborts above `maxBytes`. 6. Existing `commitFiles` unchanged.
- **Insights to read:** `server/INSIGHTS.md` › grep `octokit|github` titles.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — writes to user repositories.
- **Acceptance:**
  - [T15.A1] cmd: typecheck server
  - [T15.A2] grep: `force: false` in `server/src/adapters/github/octokit.ts` expect >=1
  - [T15.A3] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-36"
  - [T15.A4] semantic: `commitFilesFastForward` never force-updates, creates at most one commit, and deletes only `deletePaths`; the pre-existing `commitFiles` diff is empty (risk: high)
- **Verify:** typecheck server; `pnpm exec vitest run src/adapters/github/octokit-ci.test.ts`.

### T16 — Pure generators: slug, snapshot, fingerprint, workflow, validation
- **Track:** backend · **Wave:** 1 · **Depends on:** T14, T11 (yaml)
- **Goal:** Implement R3 generation as pure functions: sanitized agent slug, ordered files, manifest via `AgentManifest`, empty memory, workflow per R3 (pinned SHAs from T4, bootstrap guard, mode-dependent upload step, provider secret map), path validator, fingerprint framing, workflow validator.
- **Covers:** AC-11, AC-12, AC-14, AC-15, AC-16, AC-17, AC-18, AC-33, AC-67 (upload step), AC-69, AC-94 (secret map), AC-99, AC-101, AC-102 (generated content), AC-104, NFR-5
- **Files owned:** modify: `server/src/modules/ci/service/snapshot.ts`, `server/src/modules/ci/service/workflow.ts`, `server/src/modules/ci/service/validate-workflow.ts`, `server/src/modules/ci/runner/fingerprint.ts` · unit tests (free): `ci/service/snapshot.unit.test.ts`, `ci/service/workflow.unit.test.ts` (NEW, internal)
- **Read-only context:** `reviewer-core/src/slugify.ts:10-16`, `server/src/vendor/shared/contracts/knowledge.ts:395,667-674`, `server/src/vendor/shared/contracts/eval-ci.ts` (`AgentManifest`), T3/T4 reports.
- **Steps:** 1. `sanitizeAgentSlug`: `slugify` then strip `[^a-z0-9-]`, collapse dashes, trim, fallback `agent`. 2. `assertSafeSnapshotPaths` → `422 unsafe_snapshot_path` (via `ci/errors.ts`). 3. Workflow emitted as a deterministic string template (first line `# devdigest-workflow-format: 1`), secrets only as `${{ secrets.NAME }}`; guard is POSIX `sh` writing `installed=true|false` to `$GITHUB_OUTPUT`. 4. `validateWorkflow` with the `yaml` lib: ≤ 64 KiB, mapping, `on.pull_request` present, no `pull_request_target` anywhere. 5. Determinism test: same input → same bytes and fingerprint.
- **Insights to read:** `reviewer-core/INSIGHTS.md` › grep `slugify` titles.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — path traversal (EC-47) and supply-chain pinning.
- **Acceptance:**
  - [T16.A1] cmd: typecheck server
  - [T16.A2] test: `server/src/modules/ci/service/snapshot.test.ts` :: "AC-101"
  - [T16.A3] test: `server/src/modules/ci/service/workflow.test.ts` :: "AC-15"
  - [T16.A4] test: `server/src/modules/ci/service/workflow.test.ts` :: "AC-69"
  - [T16.A5] test: `server/src/modules/ci/service/workflow.test.ts` :: "AC-104"
  - [T16.A6] test: `server/src/modules/ci/service/validate-workflow.test.ts` :: "AC-33"
  - [T16.A7] test: `server/src/modules/ci/service/snapshot.test.ts` :: "AC-12"
  - [T16.A8] grep: `pull_request_target` in `server/src/modules/ci/service/workflow.ts` expect 0
  - [T16.A9] semantic: generated workflow contains only the three pinned `uses:` and no literal secret value (risk: high)
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/snapshot src/modules/ci/service/workflow src/modules/ci/service/validate-workflow`.

### T17 — Runner input stage: node, event, fork, config, secret, diff, revision
- **Track:** backend · **Wave:** 2 · **Depends on:** T15
- **Goal:** Implement R5 steps 1–5 in `runRunner` with injected deps: Node ≥ 22, event H/B and fork check, exact manifest/skills load from base checkout, provider/secret checks, `getPullRequest` twice with completeness and size rules.
- **Covers:** AC-56, AC-59, AC-60, AC-68, AC-97, AC-98, AC-105, AC-108
- **Files owned:** modify: `server/src/modules/ci/runner/main.ts`, `server/src/modules/ci/runner/constants.ts` · create: `server/src/modules/ci/runner/event.ts`, `server/src/modules/ci/runner/config.ts`, `server/src/modules/ci/runner/diff.ts` · unit tests (free): `ci/runner/diff.unit.test.ts`
- **Read-only context:** `server/src/adapters/github/octokit.ts:70-124`, T2/T6/T9 reports, `contracts/eval-ci.ts` (`AgentManifest`).
- **Steps:** 1. Every failure maps to `{execution_status, error_code}`; no LLM factory is called before step 5 passes (fake asserts 0 calls). 2. Config load reads exactly `.devdigest/agents/<--agent>.yaml` and listed `.devdigest/skills/<slug>.md`; no `readdir`. 3. Diff checks exactly per R5.5 order: `changed_files` > 100 → `diff_too_large` before any patch; completeness; 256 KiB; second fetch equality.
- **Insights to read:** — · **Skills:** `onion-architecture`, `security`
- **Risk:** high — untrusted PR content and trust boundary.
- **Acceptance:**
  - [T17.A1] cmd: typecheck server
  - [T17.A2] test: `server/src/modules/ci/runner/input.test.ts` :: "AC-105"
  - [T17.A3] test: `server/src/modules/ci/runner/input.test.ts` :: "AC-97"
  - [T17.A4] test: `server/src/modules/ci/runner/input.test.ts` :: "AC-108"
  - [T17.A5] test: `server/src/modules/ci/runner/input.test.ts` :: "AC-59"
  - [T17.A6] grep: `readdir` in `server/src/modules/ci/runner/**/*.ts` expect 0
  - [T17.A7] grep: `drizzle-orm|platform/|db/client|config/` in `server/src/modules/ci/runner/**/*.ts` expect 0
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/runner/input src/modules/ci/runner/diff`.

### T18 — Runner review, verdict, publish, artifact, exit
- **Track:** backend · **Wave:** 3 · **Depends on:** T17
- **Goal:** Implement R5 steps 6–10: reviewer-core single-pass with `maxRetries: 2` and provider transport `maxRetries: 2`, untrusted wrapping, policy verdict, publish per R7 with the allowlist classifier, artifact R6 (≤ 64 KiB, validated by `CiResultArtifact`), R8 exit codes, top-level catch, secret masking.
- **Covers:** AC-57, AC-58, AC-61, AC-62, AC-63, AC-64, AC-65, AC-66, AC-67, AC-96, EC-50, EC-51
- **Files owned:** modify: `server/src/modules/ci/runner/main.ts`, `server/src/modules/ci/runner/entry.ts` · create: `server/src/modules/ci/runner/review.ts`, `server/src/modules/ci/runner/publish.ts`, `server/src/modules/ci/runner/artifact.ts`, `server/src/modules/ci/runner/exit.ts` · unit tests (free): `ci/runner/exit.unit.test.ts`, `ci/runner/publish.unit.test.ts`
- **Read-only context:** `reviewer-core/src/index.ts`, `reviewer-core/src/output/to-review.ts:37-51,148-167`, `reviewer-core/src/llm/openrouter.ts:21-22,42-47,70`, `reviewer-core/src/review/run.ts:33,128-130`, T1 report.
- **Steps:** 1. Exit-code table test first (every R8 row × each `publish_status`). 2. Classifier: 422 AND event ∈ {APPROVE, REQUEST_CHANGES} AND an `errors[].message` exact match in the injected allowlist → one COMMENT re-post; else `failed` + `publish_error`. 3. Mask: register secret values and redact them from every log line, artifact field and review body; scan test with sentinels. 4. `entry.ts` reads env/argv (`--agent`, `--post`), calls `runRunner`, `process.exit(code)`.
- **Insights to read:** `reviewer-core/INSIGHTS.md` › grep `structured|grounding|retry` titles.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — merge gate exit codes, secrets, LLM.
- **Acceptance:**
  - [T18.A1] cmd: typecheck server
  - [T18.A2] test: `server/src/modules/ci/runner/run.test.ts` :: "AC-63"
  - [T18.A3] test: `server/src/modules/ci/runner/run.test.ts` :: "AC-65"
  - [T18.A4] test: `server/src/modules/ci/runner/run.test.ts` :: "AC-96"
  - [T18.A5] test: `server/src/modules/ci/runner/run.test.ts` :: "AC-58"
  - [T18.A6] test: `server/src/modules/ci/runner/run.test.ts` :: "AC-62"
  - [T18.A7] semantic: no code path returns exit code 1 except completed + fail in blocking mode (risk: high)
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/runner`.

### T19 — Runner bundle (esbuild) and cache
- **Track:** backend · **Wave:** 4 · **Depends on:** T18, T11
- **Goal:** Build `ci/runner/entry.ts` into one ESM file (platform node, target `node22`, all deps inlined), ≤ 5 MiB, built once per server start and cached (D12); production build path emits the same bundle.
- **Covers:** AC-19, NFR-1, NFR-2 (bundle size), NFR-7
- **Files owned:** modify: `server/src/modules/ci/runner/bundle.ts` · unit tests (free): none beyond the locked one
- **Read-only context:** `server/package.json` scripts (`build`), `server/tsconfig.json` (reviewer-core path alias).
- **Steps:** 1. esbuild API with the reviewer-core alias resolved; `banner` none; deterministic output (no timestamps; NFR-5). 2. In-memory promise cache. 3. If `pnpm build` does not run TS through esbuild, document in T36 how the prod bundle is produced (no `package.json` script edit without user approval: skip-worktree).
- **Insights to read:** `server/INSIGHTS.md` › grep `build|bundle|tsconfig` titles.
- **Skills:** `onion-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T19.A1] cmd: typecheck server
  - [T19.A4] semantic: only `runner/main.ts` and `runner/entry.ts` touch the Octokit adapter, through injected deps; `runner/fingerprint.ts` stays pure (no `node:fs`, no server imports); a missing esbuild at runtime yields a typed error and never breaks `pnpm build` or prod start (Arch review F2, F3, F7) (risk: normal)
  - [T19.A2] test: `server/src/modules/ci/runner/bundle.test.ts` :: "AC-19"
  - [T19.A3] semantic: bundle imports only `node:` built-ins, ≤ 5 MiB, and two builds are byte-identical (risk: normal)
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/runner/bundle`.

### T20 — ci repositories and the ingest transaction
- **Track:** backend · **Wave:** 1 · **Depends on:** T14
- **Goal:** Drizzle repositories for installations (CRUD, partial-unique-aware upsert, status/fingerprint/cursor updates) and runs (`insertCiRun` writes `agent_runs` `source='ci'`, `pr_id=null`, status ∈ completed|failed|skipped and the `ci_runs` row in one transaction; identity lookup by (repo id, run id, attempt); keyset list).
- **Covers:** AC-71 (identity), AC-73, AC-74, AC-93, AC-112 (FK behaviour), EC-40
- **Files owned:** modify: `server/src/modules/ci/repository/installations.repo.ts`, `server/src/modules/ci/repository/runs.repo.ts` · unit tests (free): none (DB → covered by locked `.it`)
- **Read-only context:** `server/src/modules/reviews/repository/run.repo.ts:105-111,135,146` (status values, reaper), `server/src/db/schema/runs.ts`.
- **Steps:** 1. Status written only from the `CiExecutionStatus` enum (type-level). 2. Unique-violation on identity → treated as "already stored" (idempotent). 3. No delete/update methods on `ci_runs` (append-only, AC-95).
- **Insights to read:** `server/INSIGHTS.md` › "Read run cost from agent_runs.cost_usd"; grep `transaction|drizzle` titles.
- **Skills:** `onion-architecture`, `postgresql-table-design`, `security`
- **Risk:** high — security-critical repository path, data integrity.
- **Acceptance:**
  - [T20.A1] cmd: typecheck server
  - [T20.A2] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-73"
  - [T20.A3] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-93"
  - [T20.A4] grep: `\.delete\(|\.update\(ciRuns` in `server/src/modules/ci/repository/runs.repo.ts` expect 0
- **Verify:** typecheck server; integration lane for `ci-sync.it` only when Docker is up (else SKIPPED).

### T21 — Preflight and preview services
- **Track:** backend · **Wave:** 5 · **Depends on:** T15, T16, T19, T20
- **Goal:** Workspace repo check (404 `repo_not_in_workspace`, zero GitHub calls), provider gate (422 `provider_unsupported` before snapshot), preflight capability matrix and secret state, preview assembling the snapshot from DB (agent, the ci-local prompt-skills query (D3), runner bundle, stored/edited workflow) with `obsolete_paths`.
- **Covers:** AC-4, AC-5, AC-7, AC-13, AC-27, AC-94, AC-101 (preview route), EC-1, EC-2, EC-16..EC-19, EC-39, NFR-1
- **Files owned:** modify: `server/src/modules/ci/service/preflight.ts`, `server/src/modules/ci/service/preview.ts` · create: `server/src/modules/ci/repository/prompt-skills.repo.ts` · unit tests (free): `ci/service/preview.unit.test.ts`
- **Read-only context:** `server/src/modules/reviews/repository/skill.repo.ts:14` and `server/src/modules/project-context/repository.ts:81-99` (D3, read-only reference for filter/order; never imported), `server/src/modules/agents/routes.ts:55` and the agents service, `server/src/platform/container.ts:230-231` (PAT `ConfigError`).
- **Steps:** 1. Order inside every route: workspace repo → provider → snapshot → GitHub. 2. Secret state per AC-27 using `owner_type`. 3. Never return the PAT or any secret value.
- **Insights to read:** `server/INSIGHTS.md` › grep `skills|loadPromptSkills|container` titles.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — authz (workspace scoping), secrets metadata.
- **Acceptance:**
  - [T21.A1] cmd: typecheck server
  - [T21.A2] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-4"
  - [T21.A3] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-7"
  - [T21.A4] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-13"
  - [T21.A5] test: `server/src/modules/ci/service/preflight.test.ts` :: "AC-27"
  - [T21.A6] test: `server/src/modules/ci/service/preflight.test.ts` :: "AC-94"
  - [T21.A7] grep: `modules/reviews/` in `server/src/modules/ci/**/*.ts` expect 0
  - [T21.A8] grep: `platform/container|drizzle-orm` in `server/src/modules/ci/service/**/*.ts` expect 0
  - [T21.A9] semantic: a free parity test (`ci/repository/prompt-skills.repo` it test) proves the ci query returns the same skills in the same order as `loadPromptSkills` for enabled, disabled, flagged and legacy rows (EC-19, AC-13) (risk: high)
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/preflight src/modules/ci/service/preview`.

### T22 — PR export core
- **Track:** backend · **Wave:** 6 · **Depends on:** T21
- **Goal:** `POST /agents/:id/export-ci`: workflow validation, `expected_fingerprint` check, per-repo lock, replacement rule, one fast-forward commit on `devdigest/ci`, PR titled "Add DevDigest CI review" against the default branch, installation state per AC-37/38/39, retry path via `findOpenPr`.
- **Covers:** AC-8, AC-9, AC-33 (route), AC-34, AC-35, AC-36, AC-37, AC-38, AC-39, AC-40, AC-102, EC-3, EC-4, EC-5, EC-10, EC-13, EC-14
- **Files owned:** modify: `server/src/modules/ci/service/export.ts` · unit tests (free): `ci/service/export.unit.test.ts`
- **Read-only context:** `server/src/modules/ci/service/preview.ts`, `server/src/modules/ci/repository/installations.repo.ts`.
- **Steps:** 1. Reject base `devdigest/ci` (`422 invalid_base`). 2. Error-code mapping for 401/403/404/409/422 with missing permission; no `pending_pr|manual|active` row on branch/commit failure. 3. Store `exported_files`, `config_fingerprint`, `agent_slug`, `agent_version`, options, workflow text.
- **Insights to read:** — · **Skills:** `onion-architecture`, `security`
- **Risk:** high — writes to user repositories.
- **Acceptance:**
  - [T22.A1] cmd: typecheck server
  - [T22.A2] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-35"
  - [T22.A3] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-39"
  - [T22.A4] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-40"
  - [T22.A5] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-102"
  - [T22.A6] test: `server/src/modules/ci/ci-export.it.test.ts` :: "AC-9"
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/export`.

### T23 — Branch conflicts and ownership record
- **Track:** backend · **Wave:** 7 · **Depends on:** T22
- **Goal:** Branch inspection (open PR reuse by number, foreign commits + touched paths, `confirm_branch_reuse`, `branch_conflict_paths`), `branch_moved` from the fast-forward result, obsolete set (this + replaced installation), `owned_files_conflict` when the branch-head content hash differs, deletions in the same commit.
- **Covers:** AC-43, AC-44, AC-45, AC-46, AC-47, AC-106 (PR), AC-107, EC-6..EC-9, EC-54, EC-55
- **Files owned:** modify: `server/src/modules/ci/service/ownership.ts`, `server/src/modules/ci/service/export.ts` · unit tests (free): `ci/service/ownership.unit.test.ts`
- **Steps:** 1. Obsolete set = recorded paths − new snapshot paths, minus shared overwritten paths. 2. Hash check via `getFileContents(…, branchHead)`. 3. Never delete an unrecorded path.
- **Insights to read:** — · **Skills:** `onion-architecture`, `security`
- **Risk:** high — deletes files in user repositories.
- **Acceptance:**
  - [T23.A1] cmd: typecheck server
  - [T23.A2] test: `server/src/modules/ci/ci-branch.it.test.ts` :: "AC-46"
  - [T23.A3] test: `server/src/modules/ci/ci-branch.it.test.ts` :: "AC-47"
  - [T23.A4] test: `server/src/modules/ci/ci-branch.it.test.ts` :: "AC-106"
  - [T23.A5] test: `server/src/modules/ci/ci-branch.it.test.ts` :: "AC-107"
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/ownership`.

### T24 — ZIP export
- **Track:** backend · **Wave:** 8 · **Depends on:** T23
- **Goal:** `POST /agents/:id/export-ci/zip`: same validated snapshot, one entry per file with exact bytes (ZIP lib from T11), no deletions, `X-DevDigest-Obsolete-Paths` header, installation `manual`.
- **Covers:** AC-41, AC-42, AC-106 (ZIP), AC-101 (ZIP), AC-102 (ZIP), NFR-11
- **Files owned:** modify: `server/src/modules/ci/service/zip.ts` · unit tests (free): `ci/service/zip.unit.test.ts`
- **Skills:** `onion-architecture`, `security`
- **Insights to read:** —
- **Risk:** normal
- **Acceptance:**
  - [T24.A1] cmd: typecheck server
  - [T24.A2] test: `server/src/modules/ci/ci-zip.it.test.ts` :: "AC-41"
  - [T24.A3] test: `server/src/modules/ci/ci-zip.it.test.ts` :: "AC-42"
  - [T24.A4] test: `server/src/modules/ci/ci-zip.it.test.ts` :: "AC-106"
  - [T24.A5] grep: `writeFile|createWriteStream` in `server/src/modules/ci/service/zip.ts` expect 0
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/zip`.

### T25 — Installation lifecycle and "Update CI config"
- **Track:** backend · **Wave:** 8 · **Depends on:** T23
- **Goal:** R4 precedence evaluator (pure) run after sync, export and agent change (read on `GET /agents/:id/ci`, no repo write); `POST /agents/:id/ci/update` re-exports each non-`replaced` installation with stored options and workflow, returning per-repo results.
- **Covers:** AC-48, AC-50, AC-51, AC-52, AC-53, AC-55, EC-11, EC-20, EC-21, EC-22
- **Files owned:** modify: `server/src/modules/ci/service/status.ts`, `server/src/modules/ci/service/update.ts` · unit tests (free): `ci/service/status.unit.test.ts` (precedence table)
- **Steps:** 1. Precedence table test first. 2. `outdated` recomputes the fingerprint from the current agent state (skills bodies included, EC-20).
- **Insights to read:** — · **Skills:** `onion-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T25.A1] cmd: typecheck server
  - [T25.A2] test: `server/src/modules/ci/ci-status.it.test.ts` :: "AC-52"
  - [T25.A3] test: `server/src/modules/ci/ci-status.it.test.ts` :: "AC-53"
  - [T25.A4] test: `server/src/modules/ci/ci-status.it.test.ts` :: "AC-48"
  - [T25.A5] test: `server/src/modules/ci/ci-status.it.test.ts` :: "AC-55"
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/status`.

### T26 — Artifact reader, validation, attribution
- **Track:** backend · **Wave:** 2 · **Depends on:** T20, T11
- **Goal:** Read the artifact zip in memory (≤ 1 MiB, single entry `devdigest-result.json`, inflate capped at 64 KiB, no disk), validate with `CiResultArtifact`, cross-check against run metadata, attribute per AC-109 (slug, `config_fingerprint`, [`activated_at`, `superseded_at`)).
- **Covers:** AC-77, AC-78, AC-79, AC-103, AC-109, EC-33, EC-34, EC-48, EC-58, EC-59
- **Files owned:** modify: `server/src/modules/ci/service/artifact.ts`, `server/src/modules/ci/service/attribution.ts` · unit tests (free): `ci/service/attribution.unit.test.ts`
- **Skills:** `onion-architecture`, `security`
- **Insights to read:** —
- **Risk:** high — untrusted archives (zip bomb).
- **Acceptance:**
  - [T26.A1] cmd: typecheck server
  - [T26.A2] test: `server/src/modules/ci/service/artifact.test.ts` :: "AC-103"
  - [T26.A3] test: `server/src/modules/ci/contracts.test.ts` :: "AC-79"
  - [T26.A4] grep: `writeFile|createWriteStream|mkdtemp` in `server/src/modules/ci/service/artifact.ts` expect 0
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/artifact src/modules/ci/service/attribution src/modules/ci/contracts`.

### T27 — Pull sync orchestration
- **Track:** backend · **Wave:** 9 · **Depends on:** T15, T25, T26
- **Goal:** R9: one sync per workspace (in-process lock, `in_progress` returned), scan window min(cursor, now − 30 d), all pages up to NFR-2, per-attempt reads for missing identities, terminal vs transient outcomes, cursor rule, rate-limit stop with `reset_at`, base-branch read driving R4, per-installation counts logged (NFR-10).
- **Covers:** AC-70, AC-71, AC-72, AC-75, AC-76, AC-80, AC-81, AC-95, AC-110, AC-111, EC-31, EC-32, EC-35, EC-36 (server), EC-37 (RR-7), EC-45, EC-56, EC-57, NFR-2, NFR-3 (server), NFR-10
- **Files owned:** modify: `server/src/modules/ci/service/sync.ts` · unit tests (free): `ci/service/sync.unit.test.ts` (cursor rule, NFR-10 log assertion)
- **Skills:** `onion-architecture`, `security`
- **Insights to read:** `server/INSIGHTS.md` › grep `polling|rate limit` titles.
- **Risk:** high — data integrity and idempotency.
- **Acceptance:**
  - [T27.A1] cmd: typecheck server
  - [T27.A2] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-71"
  - [T27.A3] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-81"
  - [T27.A4] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-110"
  - [T27.A5] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-111"
  - [T27.A6] test: `server/src/modules/ci/ci-sync.it.test.ts` :: "AC-95"
- **Verify:** typecheck server; `pnpm exec vitest run src/modules/ci/service/sync`.

### T28 — Read API: agent CI overview and CI runs list
- **Track:** backend · **Wave:** 2 · **Depends on:** T20
- **Goal:** `GET /agents/:id/ci` (`AgentCiOverview`, workspace-scoped, status evaluated) and `GET /ci/runs` (keyset, 50/page, values from `agent_runs`, stored agent name + deleted flag, unattributed). Prove isolation from local readers.
- **Covers:** AC-84 (data), AC-91, AC-112, EC-37, EC-38
- **Files owned:** modify: `server/src/modules/ci/service/read.ts` · unit tests (free): none
- **Read-only context:** `server/src/modules/pulls/repository.ts:163-170`, `server/src/modules/reviews/repository/run.repo.ts:27,49`.
- **Skills:** `onion-architecture`, `security`
- **Insights to read:** —
- **Risk:** normal
- **Acceptance:**
  - [T28.A1] cmd: typecheck server
  - [T28.A2] test: `server/src/modules/ci/ci-read.it.test.ts` :: "AC-91"
  - [T28.A3] test: `server/src/modules/ci/ci-read.it.test.ts` :: "AC-112"
- **Verify:** typecheck server.

### T29 — Client hooks and API calls
- **Track:** ui · **Wave:** 1 · **Depends on:** T14
- **Goal:** TanStack Query hooks for every R2 route, triggers always sent explicitly, ZIP blob download, keyset pagination, visibility-aware 60 s sync polling that never overlaps an `in_progress` sync.
- **Covers:** AC-22, AC-83, NFR-3
- **Files owned:** modify: `client/src/lib/hooks/ci.ts`, `client/src/lib/hooks/keys.ts`, `client/src/lib/hooks/index.ts`, `client/src/lib/api.ts` (only if a blob/header helper is missing) · unit tests (free): none beyond locked
- **Read-only context:** `client/src/lib/hooks/agents.ts`, `client/src/lib/hooks/keys.ts`.
- **Insights to read:** `client/INSIGHTS.md` › grep `hooks|query|polling` titles.
- **Skills:** `frontend-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T29.A1] cmd: typecheck client
  - [T29.A2] test: `client/src/lib/hooks/ci.test.ts` :: "AC-22"
  - [T29.A3] test: `client/src/lib/hooks/ci.test.ts` :: "AC-83"
- **Verify:** typecheck client; `pnpm test -- src/lib/hooks/ci.test.ts`.

### T30 — i18n strings
- **Track:** ui · **Wave:** 1 · **Depends on:** T14
- **Goal:** Add every new string to `ci.json` (error-code reasons one key per code, verdict help, publish status, sync banner, trust notice, triggers, Post-as help, merge hint), replace `exportWizard.blockMergeDesc`, add the CI tab label in `agents.json` and the CI Runs page title in `meta.json`.
- **Covers:** AC-31, NFR-9 (strings for AC-26, AC-29, AC-30, AC-54, AC-84, AC-100)
- **Files owned:** modify: `client/messages/en/ci.json`, `client/messages/en/agents.json`, `client/messages/en/meta.json`
- **Insights to read:** — · **Skills:** `frontend-architecture`
- **Risk:** low
- **Acceptance:**
  - [T30.A1] grep: `Requires a GitHub App` in `client/messages/en/*.json` expect 0
  - [T30.A2] test: `client/src/app/agents/[id]/_components/ExportWizard/ci-strings.test.ts` :: "AC-31"
  - [T30.A3] grep: `verdictHelp` in `client/messages/en/ci.json` expect >=2
- **Verify:** client test for `ci-strings.test.ts`.

### T31 — Agent CI tab
- **Track:** ui · **Wave:** 2 · **Depends on:** T29, T30
- **Goal:** `CI` tab after `Context` (`?tab=ci`), installations list, "Active in N repos", run history (AC-84 columns minus agent), "Fail CI on" selector via existing `PATCH /agents/:id` with help text, outdated hint, Update CI config with per-repo results, sync banner, "+ Add repository" and "Add to CI" open the wizard.
- **Covers:** AC-37 (ui), AC-42 (ui), AC-49, AC-54, AC-55 (ui), AC-82 (tab), AC-86, AC-87, AC-88, AC-89, AC-90
- **Files owned:** modify: `client/src/app/agents/[id]/_components/AgentEditor/constants.ts`, `client/src/app/agents/[id]/_components/AgentEditor/AgentEditor.tsx`, `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.tsx`, `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/index.ts` · create: further CiTab subcomponents and helpers under `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/` (new files, listed by the implementer in its report)
- **Read-only context:** `.../AgentEditor/_components/ConfigTab/ConfigTab.tsx:40` (existing `ci_fail_on` control), `client/src/lib/hooks/agents.ts`.
- **Insights to read:** `client/INSIGHTS.md` › grep `AgentEditor|tabs` titles.
- **Skills:** `frontend-architecture`
- **Risk:** normal
- **Acceptance:**
  - [T31.A1] cmd: typecheck client
  - [T31.A2] test: `client/src/app/agents/[id]/_components/AgentEditor/AgentEditor.ci-tab.test.tsx` :: "AC-86"
  - [T31.A3] test: `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.test.tsx` :: "AC-88"
  - [T31.A4] test: `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.test.tsx` :: "AC-49"
  - [T31.A5] test: `client/src/app/agents/[id]/_components/AgentEditor/_components/CiTab/CiTab.test.tsx` :: "AC-54"
- **Verify:** typecheck client; client tests for the two CI tab files.

### T32 — Export Wizard
- **Track:** ui · **Wave:** 2 · **Depends on:** T29, T30
- **Goal:** Focus-trapped four-step dialog: Target (GHA preselected, disabled "Coming soon" cards, workspace repos, preflight), Preview (files from the preview response, editable workflow, "edited" mark), Configure (triggers default, required trigger, regenerate vs keep-edits dialog, secret states, Post-as, merge hint), Install (two options, disabled PR option with reason, docs link, trust notice, obsolete paths, Back/Install, error-code handling incl. `snapshot_stale` reload).
- **Covers:** AC-1, AC-2, AC-3, AC-6, AC-10, AC-20, AC-21, AC-23, AC-24, AC-25, AC-26, AC-28, AC-29, AC-30, AC-32, AC-100, EC-12, EC-14 (ui), EC-15, NFR-8
- **Files owned:** modify/create: `client/src/app/agents/[id]/_components/ExportWizard/**` except the two locked test files
- **Read-only context:** `client/src/vendor/ui/README.md` (dialog/stepper components available in `@devdigest/ui`).
- **Insights to read:** `client/INSIGHTS.md` › grep `dialog|modal|focus` titles.
- **Skills:** `frontend-architecture`, `security` (render artifact/user text as text)
- **Risk:** normal
- **Acceptance:**
  - [T32.A1] cmd: typecheck client
  - [T32.A2] test: `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` :: "AC-25"
  - [T32.A3] test: `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` :: "AC-10"
  - [T32.A4] test: `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` :: "AC-6"
  - [T32.A5] test: `client/src/app/agents/[id]/_components/ExportWizard/ExportWizard.test.tsx` :: "AC-100"
  - [T32.A6] grep: `dangerouslySetInnerHTML` in `client/src/app/agents/[id]/_components/ExportWizard/**/*.tsx` expect 0
- **Verify:** typecheck client; `pnpm test -- ExportWizard`.

### T33 — CI Runs page
- **Track:** ui · **Wave:** 2 · **Depends on:** T29, T30
- **Goal:** `/ci-runs` thin server page (`generateMetadata` from `meta.json`) rendering `CiRunsView`: AC-84 columns, error-code reasons, verdict help, publish status with error, "Unattributed", "(deleted)", loading/empty/error+Retry, sync banner, Refresh disabled while `in_progress`, load-more with keyset cursor.
- **Covers:** AC-79 (ui), AC-82 (page), AC-84, AC-85, AC-112 (ui), EC-38
- **Files owned:** create: `client/src/app/ci-runs/page.tsx` · modify: `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.tsx`, `client/src/app/ci-runs/_components/CiRunsView/index.ts` · create: further CiRunsView subcomponents (new files under that folder; the locked test excluded)
- **Read-only context:** `client/src/components/app-shell/helpers.ts:45`, one existing `client/src/app/**/page.tsx` for the thin-page pattern.
- **Insights to read:** — · **Skills:** `frontend-architecture`, `next-best-practices` (user memory: always for Next.js work)
- **Risk:** low
- **Acceptance:**
  - [T33.A1] cmd: typecheck client
  - [T33.A2] file: `client/src/app/ci-runs/page.tsx` exists
  - [T33.A3] test: `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.test.tsx` :: "AC-84"
  - [T33.A4] test: `client/src/app/ci-runs/_components/CiRunsView/CiRunsView.test.tsx` :: "AC-85"
- **Verify:** typecheck client; `pnpm test -- CiRunsView`.

### T34 — Security audit of the feature
- **Track:** test · **Wave:** 10 · **Depends on:** T18, T22–T28
- **Goal:** Targeted security pass over `server/src/modules/ci/**`, the port extension and client CI views: path traversal, secrets, fork PR, zip bomb, ownership/delete, authz (every route scoped to the caller's workspace and agent), no `pull_request_target`, no force push, no disk writes of untrusted archives, logs carry codes/counts only.
- **Covers:** AC-58, AC-59, AC-101, AC-102, AC-103, AC-106, AC-107, AC-4 (re-verification), NFR-4, RR-1..RR-8 handling
- **Files owned:** none (findings → report to the main session; fixes go back to the owning task).
- **Skills:** `security`
- **Insights to read:** —
- **Risk:** high
- **Acceptance:**
  - [T34.A1] grep: `force:\s*true` in `server/src/modules/ci/**/*.ts` expect 0
  - [T34.A2] grep: `pull_request_target` in `server/src/modules/ci/service/workflow.ts` expect 0
  - [T34.A3] grep: `(log|logger)\.(info|warn|error|debug)\([^)]*(token|apiKey|secret|artifactBody)` in `server/src/modules/ci/**/*.ts` expect 0
  - [T34.A4] semantic: every RR-1..RR-8 has its stated mitigation implemented or its UI/doc statement present (see Risks) and every route resolves the agent and repo inside the caller's workspace (risk: high)
- **Verify:** greps above; no code change.

### T35 — Regression and final gate
- **Track:** test · **Wave:** 11 · **Depends on:** T15–T34
- **Goal:** Prove no drift and no regression: contracts identical, mcp typecheck green, full server unit + integration lanes (Docker required), full client suite, locked hashes unchanged, AC-91 isolation green, existing PR feed tests green.
- **Covers:** NFR-6, AC-91 (regression), all locked ACs at once
- **Files owned:** none
- **Steps:** 1. `scripts/check-contracts.sh`. 2. `mcp`: `npm run typecheck && npm test`. 3. server: typecheck, unit lane, integration lane (SKIPPED ≠ PASS if Docker down → gate not passed). 4. client: typecheck, `pnpm test`. 5. reviewer-core: `npm test` (unchanged, sanity). 6. Locked test sha256 check.
- **Skills:** —
- **Insights to read:** —
- **Risk:** high
- **Acceptance:**
  - [T35.A1] cmd: contracts
  - [T35.A2] cmd: typecheck mcp
  - [T35.A3] cmd: typecheck server
  - [T35.A4] cmd: typecheck client
  - [T35.A5] semantic: server integration lane ran with Docker and passed; a SKIPPED lane fails this gate (risk: high)
- **Verify:** the full suites (this is the gate task).

### T36 — Docs follow-up (doc-writer)
- **Track:** docs · **Wave:** 12 · **Depends on:** T35
- **Goal:** Update `server/README.md` §API map (R2 routes, `ci` module, runner bundle production per D12), `client/README.md` §UI route map (`/ci-runs`, `?tab=ci`), README §Roadmap M6 status; never the spec.
- **Covers:** AC-100 (docs state the ID-4 repository prerequisites), AC-32 (docs link target)
- **Files owned:** modify: `server/README.md`, `client/README.md`, `README.md`
- **Skills:** —
- **Insights to read:** —
- **Risk:** low
- **Acceptance:**
  - [T36.A1] grep: `/ci/runs` in `server/README.md` expect >=1
  - [T36.A2] grep: `ci-runs` in `client/README.md` expect >=1
- **Verify:** none.

### T37 — AC-92 / ID-3 hand-off (BLOCKED, outside worktree B)
- **Track:** docs · **Wave:** blocked · **Depends on:** ID-3 (skills / reviews / pulls modules)
- **Goal:** Record AC-92 as `blocked (ID-3)` in the final report and hand the minimal ID-3 change (explicit `source='local'` in `agentActivity`, `listRunsForPull`, `activeRunsForPull`, PR list aggregate) to the main session as a follow-up spec item. No code in worktree B; AC-92 is never marked passed on the incidental `status='done'` filter.
- **Covers:** AC-92 (blocked), RR-5
- **Files owned:** none
- **Risk:** normal
- **Acceptance:**
  - [T37.A2] test: `server/src/modules/skills/skills-agent-activity.it.test.ts` :: "AC-92"
  - [T37.A1] semantic: final report lists AC-92 as blocked (ID-3) with the four readers to change; no file under `server/src/modules/{skills,reviews,pulls}/**` is modified by this feature (risk: normal)
- **Note:** T37.A2 is non-blocking for this feature (Arch review F8); it names the ID-3-owned test (skills module, not written here); it stays unmet and AC-92 is reported `blocked (ID-3)`, never passed.
- **Verify:** `git diff --stat` shows no change under those three module directories.

## AC → task → test
| AC | Task(s) | Locked test |
|---|---|---|
| AC-1 | T32 | ExportWizard.test.tsx |
| AC-2 | T32 | ExportWizard.test.tsx |
| AC-3 | T32 | ExportWizard.test.tsx |
| AC-4 | T21 | ci-export.it.test.ts |
| AC-5 | T21, T15 | ci-export.it.test.ts |
| AC-6 | T32 | ExportWizard.test.tsx |
| AC-7 | T21 | ci-export.it.test.ts |
| AC-8 | T22 | ci-export.it.test.ts |
| AC-9 | T22 | ci-export.it.test.ts |
| AC-10 | T32 | ExportWizard.test.tsx |
| AC-11 | T16 | snapshot.test.ts |
| AC-12 | T16 | snapshot.test.ts |
| AC-13 | T21 | ci-export.it.test.ts |
| AC-14 | T16 | snapshot.test.ts |
| AC-15 | T16 (T4) | workflow.test.ts |
| AC-16 | T16 | workflow.test.ts |
| AC-17 | T16 | workflow.test.ts |
| AC-18 | T16 | workflow.test.ts |
| AC-19 | T19 | bundle.test.ts |
| AC-20 | T32 | ExportWizard.test.tsx |
| AC-21 | T32 | ExportWizard.test.tsx |
| AC-22 | T29 | hooks/ci.test.ts |
| AC-23 | T32 | ExportWizard.test.tsx |
| AC-24 | T32 | ExportWizard.test.tsx |
| AC-25 | T32 | ExportWizard.test.tsx |
| AC-26 | T32 | ExportWizard.test.tsx |
| AC-27 | T21 (T5) | preflight.test.ts |
| AC-28 | T32 | ExportWizard.test.tsx |
| AC-29 | T32 | ExportWizard.test.tsx |
| AC-30 | T32 | ExportWizard.test.tsx |
| AC-31 | T30 | ci-strings.test.ts |
| AC-32 | T32 | ExportWizard.test.tsx |
| AC-33 | T16, T22 | validate-workflow.test.ts |
| AC-34 | T22 | ci-export.it.test.ts |
| AC-35 | T22, T15 | ci-export.it.test.ts |
| AC-36 | T22, T15 | ci-export.it.test.ts |
| AC-37 | T22, T31 | ci-export.it.test.ts, CiTab.test.tsx |
| AC-38 | T22 | ci-export.it.test.ts |
| AC-39 | T22 | ci-export.it.test.ts |
| AC-40 | T22 | ci-export.it.test.ts |
| AC-41 | T24 | ci-zip.it.test.ts |
| AC-42 | T24, T31 | ci-zip.it.test.ts, CiTab.test.tsx |
| AC-43 | T23 | ci-branch.it.test.ts |
| AC-44 | T23 | ci-branch.it.test.ts |
| AC-45 | T23 | ci-branch.it.test.ts |
| AC-46 | T23 | ci-branch.it.test.ts |
| AC-47 | T23, T15 | ci-branch.it.test.ts |
| AC-48 | T25 | ci-status.it.test.ts |
| AC-49 | T31 | CiTab.test.tsx |
| AC-50 | T25, T27 | ci-status.it.test.ts |
| AC-51 | T25 | ci-status.it.test.ts |
| AC-52 | T25 | ci-status.it.test.ts |
| AC-53 | T25 | ci-status.it.test.ts |
| AC-54 | T31 | CiTab.test.tsx |
| AC-55 | T25, T31 | ci-status.it.test.ts, CiTab.test.tsx |
| AC-56 | T17 | runner/input.test.ts |
| AC-57 | T18 | runner/run.test.ts |
| AC-58 | T18, T34 | runner/run.test.ts |
| AC-59 | T17 (T6) | runner/input.test.ts |
| AC-60 | T17 | runner/input.test.ts |
| AC-61 | T18 | runner/run.test.ts |
| AC-62 | T18 | runner/run.test.ts |
| AC-63 | T18 | runner/run.test.ts |
| AC-64 | T18 (T1) | runner/run.test.ts (test-injected allowlist) |
| AC-65 | T18 | runner/run.test.ts |
| AC-66 | T18 | runner/run.test.ts |
| AC-67 | T18, T16 | runner/run.test.ts, workflow.test.ts |
| AC-68 | T17 | runner/input.test.ts |
| AC-69 | T16 | workflow.test.ts (+ manual Actions smoke, Follow-ups) |
| AC-70 | T27 | ci-sync.it.test.ts |
| AC-71 | T27, T20 | ci-sync.it.test.ts |
| AC-72 | T27 | ci-sync.it.test.ts |
| AC-73 | T20 | ci-sync.it.test.ts |
| AC-74 | T20, T27 | ci-sync.it.test.ts |
| AC-75 | T27 | ci-sync.it.test.ts |
| AC-76 | T27 | ci-sync.it.test.ts |
| AC-77 | T26, T12 | ci-sync.it.test.ts, artifact.test.ts, contracts.test.ts |
| AC-78 | T26 | ci-sync.it.test.ts |
| AC-79 | T26, T33 | ci-sync.it.test.ts, contracts.test.ts, CiRunsView.test.tsx |
| AC-80 | T27 | ci-sync.it.test.ts |
| AC-81 | T27, T15 | ci-sync.it.test.ts |
| AC-82 | T31, T33 | CiTab.test.tsx, CiRunsView.test.tsx |
| AC-83 | T29 | hooks/ci.test.ts |
| AC-84 | T28, T33 | ci-read.it.test.ts, CiRunsView.test.tsx |
| AC-85 | T33 | CiRunsView.test.tsx |
| AC-86 | T31 | AgentEditor.ci-tab.test.tsx |
| AC-87 | T31 | CiTab.test.tsx |
| AC-88 | T31 | CiTab.test.tsx |
| AC-89 | T31 | CiTab.test.tsx |
| AC-90 | T31 | CiTab.test.tsx |
| AC-91 | T28, T35 | ci-read.it.test.ts |
| AC-92 | T37 — **blocked (ID-3)** | none in worktree B (spec: server `skills` `.it`, owned by ID-3) |
| AC-93 | T20 | ci-sync.it.test.ts |
| AC-94 | T21, T16 | preflight.test.ts |
| AC-95 | T27, T20 | ci-sync.it.test.ts |
| AC-96 | T18 | runner/run.test.ts |
| AC-97 | T17 (T2) | runner/input.test.ts |
| AC-98 | T17 | runner/input.test.ts |
| AC-99 | T16 | workflow.test.ts |
| AC-100 | T32 (T6) | ExportWizard.test.tsx |
| AC-101 | T16, T21, T24 | snapshot.test.ts, ci-zip.it.test.ts |
| AC-102 | T22, T24, T34 | ci-export.it.test.ts, ci-zip.it.test.ts |
| AC-103 | T26, T15 | artifact.test.ts |
| AC-104 | T16 (T3) | workflow.test.ts |
| AC-105 | T17 (T9) | runner/input.test.ts |
| AC-106 | T23, T24 | ci-branch.it.test.ts, ci-zip.it.test.ts |
| AC-107 | T23 | ci-branch.it.test.ts |
| AC-108 | T17 | runner/input.test.ts |
| AC-109 | T26 | ci-sync.it.test.ts |
| AC-110 | T27 | ci-sync.it.test.ts |
| AC-111 | T27 | ci-sync.it.test.ts |
| AC-112 | T20, T28, T33 | ci-read.it.test.ts, CiRunsView.test.tsx |

## EC → AC (covering ACs from the spec; tasks via the table above)
| EC | AC | EC | AC | EC | AC |
|---|---|---|---|---|---|
| EC-1 | AC-6 | EC-21 | AC-51, AC-48 | EC-41 | AC-65 |
| EC-2 | AC-5, AC-6 | EC-22 | AC-53 | EC-42 | AC-98 |
| EC-3 | AC-38 | EC-23 | AC-69 | EC-43 | AC-98 |
| EC-4 | AC-39 | EC-24 | AC-59, AC-63 | EC-44 | AC-96 |
| EC-5 | AC-40 | EC-25 | AC-60, AC-63 | EC-45 | AC-95 |
| EC-6 | AC-43 | EC-26 | AC-61, AC-63 | EC-46 | AC-33, AC-68, AC-100 |
| EC-7 | AC-44, AC-45 | EC-27 | AC-64 | EC-47 | AC-101 |
| EC-8 | AC-46 | EC-28 | AC-65, AC-63 | EC-48 | AC-103, AC-77 |
| EC-9 | AC-47 | EC-29 | AC-68 | EC-49 | AC-104, AC-75 |
| EC-10 | AC-8, AC-9 | EC-30 | AC-57 | EC-50 | AC-63, AC-65, AC-84 |
| EC-11 | AC-48, AC-49 | EC-31 | AC-72 | EC-51 | AC-63 |
| EC-12 | AC-25 | EC-32 | AC-80, AC-83 | EC-52 | AC-105 |
| EC-13 | AC-33 | EC-33 | AC-75, AC-76, AC-77 | EC-53 | AC-97 |
| EC-14 | AC-34 | EC-34 | AC-78 | EC-54 | AC-106 |
| EC-15 | AC-23 | EC-35 | AC-81 | EC-55 | AC-107, AC-108 |
| EC-16 | AC-27, AC-28 | EC-36 | AC-82 | EC-56 | AC-110, AC-72 |
| EC-17 | AC-27, AC-28 | EC-37 | AC-84, AC-95, AC-112 | EC-57 | AC-111 |
| EC-18 | AC-7, AC-94 | EC-38 | AC-84 | EC-58 | AC-109 |
| EC-19 | AC-13 | EC-39 | AC-4 | EC-59 | AC-77, AC-79 |
| EC-20 | AC-52 | EC-40 | AC-73, AC-93 | | |

## Integration dependencies and residual risks handling
| Item | Handling in this plan |
|---|---|
| ID-1 fast-forward commit | T12 (interface), T15 (impl), T22/T23 (use); `commitFiles` untouched (T15.A2) |
| ID-2 dependencies | T7 (choice), T11 (single dependency task) |
| ID-3 `source` filtering | T37 blocked hand-off; AC-91 holds via `pr_id=null` (T28) |
| ID-4 repo prerequisites | AC-100 text (T32), docs link, T36 |
| RR-1 workflow not tamper-proof | T6 verifies; AC-100 notice (T32); no UI text claims a tamper-proof gate (T34.A4) |
| RR-2 artifacts not proof | AC-77/AC-78 validation (T26); UI shows data as informational (T33) |
| RR-3 fork exits 3 | T17 + T18 exit table; help text in T32 Configure |
| RR-4 retention | append-only repo (T20.A4), AC-95 (T27) |
| RR-5 incidental `agentActivity` exclusion | T37 |
| RR-6 org secrets unknown | AC-27 (T21) |
| RR-7 deleted agent's unsynced runs | T27: no installation → not ingested (cascade), documented in T36 |
| RR-8 no truncation flag | T2 verifies; AC-97 checks (T17) |

## Risks
- A PV contradicts the spec (T2 binary files, T8 artifact-per-attempt, T9 moving base SHA) — T10 stops before any code; user decides.
- Octokit adapter not bundle-safe (server-only imports) or bundle > 5 MiB — T2 detects early; fallback is a minimal fetch-based GitHub client inside `ci/runner/` (needs user approval because the spec names `getPullRequest`).
- `loadPromptSkills` cross-module import was rejected by the architecture review (F1); resolved by the ci-local query + parity test (D3). Residual risk: the two queries can drift; the parity test (T21) is the guard.
- `server/package.json` skip-worktree with local edits — T11 preserves them; never commits the file.
- Docker down → integration lanes SKIPPED; the feature cannot pass T35 until Docker is available.
- In-process locks (D9) do not protect multiple API processes — documented, single-process local-first assumption.
- Partial unique index with legacy NULL-status rows — legacy rows are ignored by the service; T12 verifies there are no such rows in seeds.
- Production runner bundle needs esbuild at build stage only (devDependency) — D12; T19 documents the prod path.

## Definition of Done
- T10 gate passed with no unresolved material contradiction; every PV report archived in the run dir.
- All locked tests (T14) pass unchanged (sha256 intact); every AC except AC-92 has a passing test; AC-92 reported `blocked (ID-3)`.
- `scripts/check-contracts.sh` green; `mcp` typecheck green; server, client typecheck green; server unit + integration (Docker) and client suites green.
- No file changed under `server/src/modules/{reviews,pulls,skills}/**`, no `agent_runs` column change, migration additive.
- T34 security audit has no open high finding; architecture-reviewer (plan and final) and plan-verifier pass.
- Docs updated (T36); insights captured by the main session; `pr-self-review` passes before push.

## Follow-ups
- Manual end-to-end Actions smoke on a real repository (AC-69 manual part, R8b job conclusions, bootstrap on the installation PR).
- e2e browser flow: CI tab → wizard → ZIP download → CI Runs page (`e2e/`).
- ID-3 change in skills/reviews/pulls (T37).
- If T1 confirms allowlist messages later, a one-line constant update + test.

## Proposed extras (not planned)
- Attribution fallback to the single non-`replaced` installation for artifact-less runs (Open question #3).
- Postgres advisory locks for multi-process safety.

## Open questions / assumptions — RESOLVED (user, 2026-12-18)
1. Execution mode: single-agent, sequential execution.
2. D5 approved (historical config fingerprint preserves revision attribution); D6 approved (`obsolete_paths` in the preview response, no extra HTTP header); D7 approved (typed `AgentCiOverview`); D8 approved (opaque keyset cursor, stable ordering); D9 approved (additive optional PR `number`).
3. Runs without reliable attribution are stored as `unattributed`, never assigned to the current agent (AC-109 literally; no fallback).
4. `loadPromptSkills`: no existing public interface and a cross-module import was rejected by the architecture review (F1, CRITICAL) → ci-local read-only query reusing reviewer-core's flagging helpers, with a parity test; nothing outside worktree B changes (D3). The user's 'no duplicated logic' condition is met for the safety rule, not for the 6-line SELECT — flagged for the user in the Research Gate report.
5. In-process locking approved for the single-server MVP.
6. AC-92 stays BLOCKED by ID-3.
7. Docker integration tests are mandatory before the final verification gate (T35); SKIPPED is not PASS.
Questions are not reopened unless research (T1–T10) reveals a material architectural contradiction.

## User decisions confirmed (2026-12-18)
- **ZIP dependency (T7, T11):** exactly one runtime ZIP library (`fflate@0.8.4` exact pin, chosen in T7 against Node 22, repo conventions, footprint, license, advisories, maintenance; conditional on the pre-install advisory re-check), never a hand-written ZIP, no other new dependencies. It is added by the single dependency task T11 together with `esbuild` (dev) and the YAML parser. ZIP and PR share the same validated snapshot (AC-41, AC-101, AC-102, NFR-11).
- **Exit code vs publishing (AC-63/65, R8, R8b):** review execution, verdict and GitHub publishing are independent. Blocking: pass 0, `ci_fail_on` violation 1, execution failure 2, fork PR 3; publishing failure never changes them and is shown via `publish_status` / `publish_error` and the UI. Artifact-upload failure is a separate result-delivery failure with the job conclusion fixed in R8b (verified by T3). No new UI selector for publishing-failure policy.
- **422 allowlist:** empty until T1 confirms concrete GitHub messages; no broad fallback, no invented messages.
- **ID-3:** stays an explicit integration dependency; AC-92 stays `blocked (ID-3)` (T37); no change to skills, `agentActivity` or other modules outside worktree B.
- Open questions are resolved (section above).
- **Revision 2026-12-18 (user):** AC-105 base-SHA strictness kept (no spec change); R8b "failed step stays visible" removed; PV facts recorded in Interfaces; dependency pins and ZIP mitigations approved conditionally; T11–T13 authorized without stops in between, stop after T13.
