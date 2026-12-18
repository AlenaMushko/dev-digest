# Spec: Export to CI
Spec ID: export-to-ci
Parent: none
Created: 2026-12-18
Status: approved
Supersedes: none

## Problem and user

**Users.** (1) An *agent owner* who has tuned a review agent in the local studio (prompt, model,
skills, `ci_fail_on`) and wants it to review every pull request of a team repository without the
studio running. (2) A *repository maintainer* who must accept that configuration through normal
code review and may use it as a merge gate. (3) A *team lead* who audits CI reviews in the studio.

**What exists today (verified):**
- Contracts are declared but unused by any module: `CiTarget`, `CiFile`, `AgentManifest`,
  `CiExportInput` (`POST /agents/:id/export-ci`), `CiInstallation`, `CiExport`, `CiRunStatus`, `CiRun`,
  `CiResultArtifact` (`server/src/vendor/shared/contracts/eval-ci.ts:133-239`). Outside `vendor/shared`
  only `server/src/db/schema/ci.ts` and a comment in `reviewer-core/src/review/run.ts:27` reference them.
- Tables `ci_installations` (agent, repo, target, installed_at) and `ci_runs` (installation, pr_number,
  ran_at, status, findings_count, cost_usd, github_url, source) exist (`server/src/db/schema/ci.ts:4-26`).
- `agent_runs.source` accepts `'local' | 'ci'`, default `'local'` (`server/src/db/schema/runs.ts:24`);
  `agent_runs.pr_id` is nullable (`runs.ts:14`); `agent_runs.status` is free text (`runs.ts:21`); local
  runs use `running | done | failed | cancelled` (`server/src/vendor/shared/contracts/trace.ts:111`,
  `server/src/modules/reviews/repository/run.repo.ts:135,146`).
- No `ci` module is registered (`server/src/modules/index.ts:32-49`).
- The GitHub port can commit files atomically to a branch, open a PR and find an open PR by head branch
  (`server/src/vendor/shared/adapters.ts:157-165`); the Octokit implementation updates an existing branch
  with `force: true` (`server/src/adapters/github/octokit.ts:309-316`). The port has no Actions,
  artifact, contents, permission or secret-metadata methods (`adapters.ts:145-169`).
- The CI gate policy `CiFailOn = never | critical | warning | any` is stored per agent
  (`server/src/db/schema/agents.ts:25-27`, `contracts/knowledge.ts:667-674`), edited on the agent Config
  tab (`client/src/app/agents/[id]/_components/AgentEditor/_components/ConfigTab/ConfigTab.tsx:40`) via
  `PATCH /agents/:id` (`server/src/modules/agents/routes.ts:55`). A change bumps `agents.version`
  (`server/src/modules/agents/helpers.ts:101`); linking skills bumps it too
  (`server/src/modules/agents/repository.ts:303-325`); editing a skill body bumps only the skill's version
  (`server/src/modules/skills/repository.ts:126-140`).
- The engine already maps findings + `ci_fail_on` to a GitHub review deterministically: `gateTriggered`,
  `countBlockers`, `toReviewPayload` (no findings → `APPROVE`, gate tripped → `REQUEST_CHANGES`, else
  `COMMENT`) (`reviewer-core/src/output/to-review.ts:37-51,148-167`). Its LLM adapter is
  OpenAI-compatible and serves ids `openai | openrouter` only (`reviewer-core/src/llm/openrouter.ts:42-47`);
  cost is injected and "the runner passes none" (`openrouter.ts:21-22`). There is no runner entry point
  (`reviewer-core/README.md:7-9`).
- The agent editor has tabs `config | skills | context` only
  (`client/src/app/agents/[id]/_components/AgentEditor/constants.ts:11-15`); the sidebar already maps
  `/ci-runs` (`client/src/components/app-shell/helpers.ts:45`); UI strings exist in
  `client/messages/en/ci.json`, including the contradictory `exportWizard.blockMergeDesc`
  "Requires a GitHub App …" (`ci.json:71`).

**Why now.** Roadmap M6 "Export to CI" (`README.md:88`).

**Packages.** `server` (new module `server/src/modules/ci/` incl. `ci/runner/`, routes, ingest, DB
migration, GitHub port extension), `client` (Export Wizard N12, CI Runs page N13, agent CI tab),
`reviewer-core` (consumed by the runner through its public `src/index.ts`; no engine change expected),
both `vendor/shared` copies.

**Designs.** 1 Target, 2 Agent CI tab, 3 Preview, 4 Configure (screenshots reviewed). 5 Install: the file
was unavailable; the textual description was used (two options "Open a PR with these files"
(recommended) and "Copy files as a zip", docs link, Back / Install).

## Goals / Non-goals

**Goals**
- G1. From the agent CI tab, export an agent to a workspace repository through four wizard steps
  (Target → Preview → Configure → Install) ending in a PR from branch `devdigest/ci`, or a ZIP.
- G2. Nothing is ever written to the base branch by DevDigest; the export is reviewed like any code.
- G3. The generated workflow is self-contained: the bundled runner travels in the export and is run
  with `node`; the only external actions are the official `actions/checkout`, `actions/setup-node`
  and `actions/upload-artifact`, each pinned to a commit SHA; no DevDigest marketplace action.
- G4. CI results are pulled into the studio idempotently as `agent_runs` rows (`source='ci'`) with a
  1:1 `ci_runs` extension, and shown on the CI Runs page and the agent CI tab.
- G5. Merge blocking works through a required status check driven by the runner exit code; it never
  depends on the ability to post `APPROVE`.
- G6. CI runs never leak into the PR feed, the PR run history or local agent stats.

**Scope.** GitHub Actions target only; one active DevDigest CI installation per repository (MVP);
pull-based sync through the existing local PAT; providers supported by the runner = those reviewer-core
already serves: `openai`, `openrouter` (`reviewer-core/src/llm/openrouter.ts:42-47`).

**Non-goals**
- CircleCI, Jenkins, Generic CLI generation (shown disabled "Coming soon").
- Webhooks, tunnels, a public ingest endpoint or any new infrastructure.
- `pull_request_target` or any privileged run of fork code.
- Changes to the multi-agent run service or the PR feed (`server/src/modules/reviews/**`,
  `server/src/modules/pulls/**`, multi-agent UI).
- Persisting CI findings as `findings` rows, run traces for CI runs, memory content (the exported
  `.devdigest/memory.jsonl` is empty; memory is M7, `README.md:89`).
- Future improvements (deferred by the user): "Remove from CI", per-file copy, CI Runs filters beyond
  this spec (the unused filter strings in `ci.json:10-15` stay unused).
- Setting repository secrets or branch protection from DevDigest.
- An Anthropic adapter for the runner, or automatic re-routing of unsupported providers through OpenRouter.
- Chunking, map-reduce or multi-agent review in CI (the runner always runs single-pass, AC-96).
- Artifact signing or attestation (artifacts are validated, not cryptographically proven, RR-2).
- Retry infrastructure for GitHub publishing beyond the single classified fallback (R7).

## User stories
- US-1. As an agent owner, I want "Add to CI" on the agent CI tab to open a four-step Export Wizard,
  so that I can deploy the agent without leaving the studio.
- US-2. As an agent owner, I want to preview every file that will be exported and edit the workflow,
  so that nothing unexpected lands in my repository.
- US-3. As an agent owner, I want to choose PR triggers and how results are posted, and see which
  secrets the workflow expects, so that the CI review fits my team.
- US-4. As an agent owner, I want the export to arrive as one atomic commit on `devdigest/ci` with a PR
  (or as a ZIP when a PR is impossible), so that the configuration is reviewed like any other code.
- US-5. As a repository maintainer, I want the workflow to run a bundled runner from trusted base
  content, so that the review depends on no external DevDigest action and a PR cannot rewrite its reviewer.
- US-6. As a team lead, I want a CI Runs page with PR, repository, agent, verdict, findings, cost,
  duration and a link to the Actions job, so that I can audit automated reviews.
- US-7. As an agent owner, I want the agent CI tab to show installations per repository with status and
  versions, the agent's CI run history and the "Fail CI on" selector, so that I can manage the gate.
- US-8. As a studio user, I want CI runs kept separate from local runs, so that the PR feed and local
  agent stats stay correct.

## Acceptance criteria (EARS)

### Reference model (normative; the ACs below test it)

**R1. Data model (in words; no new `agent_runs` columns).**
- *CI run* = one `agent_runs` row with `source='ci'`, `pr_id=null`, `agent_id` from the installation,
  `workspace_id` of the agent, `provider`, `model`, `ran_at`, `duration_ms`, `findings_count`,
  `blockers`, `cost_usd` (nullable; `agent_runs.cost_usd` stays the source of truth, server INSIGHTS
  "Read run cost from agent_runs.cost_usd"), `error`, `score=null`, and `status` = the factual CI
  execution status `completed | failed | skipped`. These values are valid for the existing model:
  `agent_runs.status` is free text with no enum and no CHECK constraint (`runs.ts:21`,
  `server/src/db/migrations/0000_init.sql`), and the API field `RunSummary.status` is
  `z.string().nullable()` (`trace.ts:111`). `source` carries the origin; status is not an isolation
  mechanism (see ID-3). Ingest never writes `running`, so the boot reaper (`run.repo.ts:105-111`) never
  touches CI rows.
- Plus exactly one `ci_runs` row (1:1, unique `agent_run_id`, cascade delete with the run) holding:
  `ci_installation_id`, repository full name, GitHub repository id, workflow run id, run attempt,
  `pr_number`, head SHA, base SHA, `github_url` (job/run URL), `execution_status`, `verdict`
  (`pass | fail | null`), `review_event` (`approve | comment | request_changes | null`, the `Verdict`
  enum of `contracts/findings.ts:26`), `review_event_fallback` (bool), `publish_status`
  (`posted | fallback_comment | not_posted | failed`), `publish_error` (HTTP status + GitHub message,
  nullable), `error_code` (execution error, nullable), artifact schema version,
  config fingerprint reported by the runner (R6), `attribution` (`confirmed | unattributed`, AC-109) and
  historical metadata copied at ingest from the attributed installation: agent name and agent slug.
  `ci_installation_id` is nullable (FK `ON DELETE SET NULL`, already so in `ci.ts:17-19`), so deleting an
  agent or installation never deletes a CI run (AC-112). Unique key: (GitHub repository id, workflow run id, run attempt).
  Legacy columns `ci_runs.findings_count`, `ci_runs.cost_usd`, `ci_runs.status`, `ci_runs.source` are not
  written (no destructive migration); API values come from `agent_runs`.
- *Installation* = `ci_installations` row extended with: `workspace_id` (backfilled from the agent),
  GitHub repository id, base branch, branch (`devdigest/ci`), `status` (R4), PR number + URL, last
  DevDigest commit SHA on the branch, export options (triggers, `post_as`, target), final workflow text,
  `agent_version`, `workflow_format_version`, `exported_fingerprint`, `applied_fingerprint` (nullable), `exported_files` (the *ownership record*: path →
  SHA-256 of every file of the last export; AC-106), `applied_commit_sha`, `activated_at` (date of the base
  commit at which sync confirmed `active`) and `superseded_at` (set when another installation of the repository
  becomes `active`, AC-109),
  last sync time, sync cursor, last sync error code + time. Unique: (`workspace_id`, repository) among
  rows whose status is not `replaced`. A `replaced` row is kept as history (never deleted by replacement) and
  stays a candidate for attributing old runs (AC-109).

**R2. API surface (Zod contracts in `contracts/eval-ci.ts`, additive; both copies byte-identical).**
| Route | Purpose | Contract |
|---|---|---|
| `POST /agents/:id/ci/preflight` | PAT checks, secret presence, provider support, existing installation / branch state for a repo | new `CiPreflight` |
| `POST /agents/:id/export-ci/preview` | generate the export snapshot, no side effects | new `CiExportPreview` (`files: CiFile[]`, `fingerprint`, `workflow_format_version`) |
| `POST /agents/:id/export-ci` | install via PR (existing route name) | `CiExportInput` + nullable `workflow_yaml`, `expected_fingerprint`, `confirm_replace` (default false), `confirm_branch_reuse` (default false) → `CiExport` |
| `POST /agents/:id/export-ci/zip` | same snapshot as `application/zip` | input as above |
| `POST /agents/:id/ci/update` | re-export every installation of the agent | new `CiUpdateResult` (per-repo result list) |
| `GET /agents/:id/ci` | installations + this agent's CI runs | `CiInstallation[]` (extended) + `CiRun[]` |
| `POST /ci/sync`, `GET /ci/sync` | start / read the pull sync | new `CiSyncStatus` (`status` = one of `idle`, `in_progress`, `rate_limited`, `error`; plus `last_success_at`, `reset_at`, `error_code`) |
| `GET /ci/runs` | CI Runs page, newest first, cursor-paginated (50 per page) | `CiRun[]` (extended) |
| `PATCH /agents/:id` (existing) | "Fail CI on" | existing `ci_fail_on` field |

Extensions keep existing fields and explicit nulls; `CiRunStatus` (`eval-ci.ts:205`) is kept but not used
by new code; new enums `CiExecutionStatus = completed | failed | skipped`, `CiVerdict = pass | fail`,
`CiInstallationStatus` (R4). `CiResultArtifact` is redefined as the versioned artifact (R6); it has no
consumer today (see Problem).

**R3. Export snapshot and file-generation contract.** For agent A, repo R, options O the server produces
an ordered list of files (count is data, never a constant):
1. `.devdigest/agents/<agent-slug>.yaml` — parses with `AgentManifest` (`eval-ci.ts:152-168`), includes
   `name`, `provider`, `model`, `system_prompt`, `skills` (slugs), `strategy`, `ci_fail_on`.
2. `.devdigest/skills/<skill-slug>.md` — one per skill in the set `loadPromptSkills(agent)` returns
   (`server/src/modules/reviews/run-executor.ts:218`), i.e. the same skills a local review would use;
   slug = skill `name` (unique per workspace, `server/src/db/schema/skills.ts:39-40`).
3. `.devdigest/memory.jsonl` — empty (0 bytes).
4. `.devdigest/runner/agent-runner.mjs` — the self-contained esbuild bundle of `server/src/modules/ci/runner/`
   (format ESM, platform node, target `node22`; all dependencies inlined).
5. `.github/workflows/devdigest-review.yml` — the only editable file.
`<agent-slug>` = `slugify(agent name)` (`reviewer-core/src/slugify.ts:10-16`) with every character outside
`[a-z0-9-]` removed and dash runs collapsed (`slugify` alone keeps `/` and `.`, which would allow path
traversal), or `agent` when empty. Skill slugs must match the `SkillName` pattern `^[a-z0-9]+(-[a-z0-9]+)*$`
(`contracts/knowledge.ts:395`). Every snapshot path is re-checked when the snapshot is built: relative,
`/`-separated, no empty, `.` or `..` segment, no leading `/`, no backslash, unique; a violation rejects the
whole snapshot with `422 unsafe_snapshot_path`. PR install and ZIP use this same validated snapshot. *Fingerprint* = SHA-256 over the files sorted by path, each as
path + NUL + byte length + NUL + bytes. Triggers and `post_as` live in the workflow, `ci_fail_on` in the
manifest, so the fingerprint covers manifest, skills, memory, runner, triggers, output mode, gate and the
final workflow. `workflow_format_version` = integer generator version (starts at 1) written as the first
comment line of the generated workflow. Secrets appear only as `${{ secrets.<NAME> }}` references.

Generated workflow (requirements, not code): `on.pull_request.types` = selected triggers;
top-level `permissions` = `contents: read`, plus `pull-requests: write` only when `post_as` ≠ `none`;
`runs-on: ubuntu-24.04`; `timeout-minutes: 15`; step 1 `actions/checkout` pinned to a full commit SHA,
`ref: ${{ github.event.pull_request.base.sha }}`, `persist-credentials: false`; step 2
`actions/setup-node` pinned to a full commit SHA with `node-version: 22` (explicit LTS major, the version
every repo CI workflow uses, e.g. `.github/workflows/server-unit.yml:51`, and root `AGENTS.md` "Node ≥22";
never `latest`/`lts/*`); step 3 a shell guard that exits 0 with a notice and sets the step output
`installed=false` when `.devdigest/runner/agent-runner.mjs` is absent at the base (bootstrap), else
`installed=true`; step 4 (only when `installed == 'true'`)
`node .devdigest/runner/agent-runner.mjs` with the post mode and `--agent <agent-slug>` as arguments and the env
`GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` and `<PROVIDER_KEY>: ${{ secrets.<PROVIDER_KEY> }}`;
step 5 `actions/upload-artifact` pinned to a full commit SHA, run when `always()` and
`installed == 'true'`, artifact name `devdigest-result-${{ github.run_attempt }}` (one artifact per run attempt, so a re-run never collides with an earlier attempt's artifact; PV-8), file `devdigest-result.json`. The artifact is
part of the result-delivery contract, not optional publishing, so the upload step is mode-dependent
(R8b): blocking → `if-no-files-found: error`, no `continue-on-error`; advisory →
`if-no-files-found: warn`, `continue-on-error: true`.
Provider key name (from `agents.provider`, `agents.ts:15`), supported providers only:
`openrouter → OPENROUTER_API_KEY`, `openai → OPENAI_API_KEY`. No mapping exists for `anthropic`;
such agents are rejected before any snapshot is generated (AC-7, AC-94).

**Ownership of generated files.** DevDigest owns exactly the paths recorded in the installation's `exported_files`
(R1) and nothing else. A repeat export, agent rename, skill removal or agent replacement computes the
*obsolete set* = recorded paths (of this installation, and of the replaced installation on `confirm_replace`)
that are absent from the new snapshot, and removes them in the **same atomic commit** as the new files
(AC-106). A recorded path whose content on the branch head no longer matches its recorded SHA-256 is not
confirmed as DevDigest-owned and yields an explicit conflict instead of deletion (AC-107). Paths never
recorded (user or foreign files, including other YAML files under `.devdigest/`) are never deleted, and the
runner never reads them (AC-108). The shared paths `memory.jsonl` and `runner/agent-runner.mjs` are
overwritten, not deleted, on replacement. ZIP exports delete nothing: the response lists `obsolete_paths`
and the Install step tells the user to remove them.

**R4. Installation lifecycle.**
```
(none) --PR install ok--> pending_pr --base fingerprint == exported--> active
(none) --ZIP download--> manual --base fingerprint == exported--> active
pending_pr --remote op failed after commit--> error --retry ok--> pending_pr
active --current fingerprint != applied--> outdated --update PR opened--> pending_pr
active --base files changed by someone else--> drifted
any (same repo) --other agent installed with confirm_replace--> replaced
```
`active` requires that sync read the exported paths from the base branch and their fingerprint equals
`exported_fingerprint` (then `applied_fingerprint` := it). An open PR or a downloaded ZIP is never `active`.
`outdated` = recomputed fingerprint of the agent's current export (same stored options and stored
workflow text) ≠ `applied_fingerprint`.
*Precedence* (first matching rule wins, evaluated after every sync, export and agent change):
1. `replaced` (terminal; set only by a confirmed replacement). 2. `error` (a remote operation failed; cleared by
a successful retry). 3. `drifted` (base-branch hash equals neither `exported_fingerprint` nor
`applied_fingerprint`, and at least one exported path exists on base). 4. `outdated` (base equals
`applied_fingerprint`, current export differs). 5. `active` (base equals `exported_fingerprint`).
6. `pending_pr` (open installation PR, base not yet matching). 7. `manual` (ZIP only). A `pending_pr` update
whose base still equals `applied_fingerprint` is therefore not `drifted`.

**R5. Runner execution flow** (`agent-runner.mjs`, Node 22, no DevDigest server at runtime):
1. Check Node major ≥ 22 → else `failed/node_unsupported`.
2. Read `GITHUB_EVENT_PATH`; if the PR head repository ≠ base repository → `skipped/fork_pr` (no LLM call).
   Record the event's head SHA **H** and base SHA **B**; every later step is bound to them.
3. Load manifest, skills, memory from the checked-out base commit only: the manifest is exactly
   `.devdigest/agents/<slug>.yaml` where `<slug>` is the `--agent` argument, the skills are exactly those the
   manifest lists; no directory is enumerated (AC-108). Validate with `AgentManifest` → else `failed/config_invalid`.
4. If the provider has no runner adapter → `failed/provider_unsupported`; if the provider secret env is
   empty → `failed/llm_secret_missing` (no LLM call).
5. Fetch the PR metadata and file patches through the existing `GitHubClient.getPullRequest`
   (`octokit.ts:70-124`: `pulls.get` incl. `changed_files`, then the first page of up to 100 files with `patch`)
   using `GITHUB_TOKEN`, never from a checkout of the PR head. `PrDetail` gains an additive `base_sha`.
   The three calls inside `getPullRequest` are not atomic, so the revision is checked twice (AC-105):
   the returned `head_sha` and `base_sha` must equal **H** and **B**; after the diff is assembled a second
   `getPullRequest` must return the same `head_sha`, `base_sha`, `files_count` and file list; otherwise →
   `failed/pr_revision_changed`, no LLM call. Size first: `changed_files` > 100 → `failed/diff_too_large`
   before any review attempt (AC-98). The diff is **complete** only when the number of listed files equals
   `changed_files` and every listed file with `additions + deletions > 0` has a `patch`; otherwise, or on any
   fetch error, → `failed/diff_unavailable`, no LLM call (AC-97). GitHub exposes no truncation flag, so these
   checks are the whole completeness proof (PV-2, RR-8). A complete diff above 256 KiB of patch text →
   `failed/diff_too_large`. No chunking or map-reduce. A push after the second check does not invalidate the
   result: artifact and review stay bound to **H** (`commit_id`), and the push starts its own workflow run.
6. Run the reviewer-core review with `strategy: 'single-pass'` regardless of the manifest strategy
   (`reviewer-core/src/review/run.ts:128-130`) and `maxRetries: 2` (`DEFAULT_REVIEW_MAX_RETRIES`,
   `run.ts:33`): at most 1 review call = at most 3 structured-output attempts per run; each attempt makes at most 3 HTTP
   tries (provider transport `maxRetries: 2`, set explicitly by the runner, `openrouter.ts:70`), so the hard upper
   bound is 9 provider HTTP requests per run (AC-96). Grounding is mandatory.
   Structured-output or LLM failure → `failed/llm_error` or `failed/llm_output_invalid`, verdict null.
7. Verdict: `fail` iff `gateTriggered(findings, ci_fail_on)` (`to-review.ts:37-40`), else `pass`;
   `blockers = countBlockers(...)`. The verdict is a **policy verdict**, not a statement that there are no
   findings: `pass` means the blocking policy did not trigger, so with `ci_fail_on=never` the verdict is always
   `pass` even when findings exist (AC-62; shown in the UI help text, AC-54, AC-84).
8. Publish per `post_as` (R7). 9. Write `devdigest-result.json` (R6). 10. Exit per R8.

**R6. Result artifact `devdigest-result.json` (`CiResultArtifact`, `schema_version: 1`).** Fields:
`schema_version`; `execution_status` (`completed | failed | skipped`); `verdict` (`pass | fail | null`);
`error_code` (nullable); `findings_count`, `critical`, `warning`, `suggestion`, `blockers` (ints, nullable
when not completed); `cost_usd` (nullable); `duration_ms`; publishing result, independent of the
execution result: `review_event`, `review_event_fallback`, `publish_status`, `publish_error`; `repository` (full name) and `repository_id`; `pr_number`; `head_sha`, `base_sha`;
`workflow_run_id`, `run_attempt`; `agent` (slug), `provider`, `model`; `config_fingerprint` (SHA-256, same framing as R3, over the loaded manifest file and the skill files it lists,
sorted by path); `runner_version`. Validation is one flow (AC-77): `verdict` is `pass | fail` exactly when
`execution_status=completed` and `null` otherwise, `error_code` is non-null exactly when status ≠ `completed`;
any other combination fails `CiResultArtifact`. Max 64 KiB.

**R7. Publish policy.** Review execution and GitHub publishing are independent: publishing never changes
`execution_status`, `verdict`, findings counts or the artifact being written.
`github_review`: post a review with the event from `toReviewPayload` (`to-review.ts:156-161`).
*Classified "native event unavailable" error* = HTTP 422 to a review whose event is `APPROVE` or
`REQUEST_CHANGES` AND the response `errors[]` contains a message from the allowlist
`NATIVE_EVENT_UNAVAILABLE` (exact string match). Only then the runner re-posts once as `COMMENT` whose body
starts with "DevDigest verdict: PASS|FAIL (native review event unavailable: <GitHub message>)" and sets
`review_event_fallback=true`, `publish_status=fallback_comment`. Allowlist candidates — **unverified in
this repo**, to be confirmed against GitHub's API documentation or a live response before they are
added (PV-1): "GitHub Actions is not permitted to approve pull requests.", "Can not approve
your own pull request", "Can not request changes on your own pull request". Until a message is confirmed
it is not in the allowlist. Every other error — unclassified 422 (e.g. an unresolvable inline-comment
line), 401, 403, 404, 5xx, network — → `publish_status=failed` with `publish_error`, no fallback, no
retry beyond the existing `withRetry` of the port. A `COMMENT` is never reported as a native approval.
`pr_comment`: one issue comment with the same body including the DevDigest verdict text. `none`: nothing
posted (`publish_status=not_posted`).

**R8. Exit-code and verdict matrix** (advisory = `ci_fail_on: never`; blocking = any other value).
| Execution status | Verdict | Advisory exit | Blocking exit |
|---|---|---|---|
| completed | pass | 0 | 0 |
| completed | fail | — (cannot occur: `never` never trips) | 1 |
| failed (any `error_code`, incl. `diff_unavailable`, `diff_too_large`, `llm_*`, `node_unsupported`) | null | 0 | 2 |
| skipped (`fork_pr`) | null | 0 | 3 |
| bootstrap guard (no runner at base; runner and upload steps skipped, no artifact) | — | 0 | 0 |
The runner exit code depends only on execution status, verdict and `ci_fail_on`; a failure to publish the
GitHub review or PR comment never changes the verdict or the exit code, so merge blocking through a
required status check does not depend on posting `APPROVE`. A publish failure is never reported as
success: it is surfaced as a job error annotation, in `publish_status` / `publish_error` of the artifact
and `ci_runs`, and in the UI (AC-65, AC-84). The runner catches every error at top level and maps it to
`failed` (exit 2 blocking / 0 advisory), so an uncaught exception can never produce the policy code 1.
A completed artifact with a missing or invalid verdict fails artifact validation (R6, AC-77/AC-79): ingest
stores `failed/artifact_invalid` with verdict null (UI "unknown"), never `pass`. The verdict is a policy
verdict (R5 step 7): in advisory mode `pass` does not mean "no findings".

**R8b. Job conclusion** (what a required status check sees = runner step result + artifact upload result).
| Runner step | Artifact upload | Advisory job conclusion | Blocking job conclusion |
|---|---|---|---|
| exit 0 | ok | success | success |
| exit 0 | upload step fails or no file | success; the failed step stays visible in the job log (`continue-on-error`) and ingest records `artifact_missing` | failure |
| exit 1 / 2 / 3 | any | — (advisory exits 0) | failure |
| bootstrap (`installed=false`) | skipped | success | success |
Artifact-upload failure is distinct from publishing failure: publishing affects only `publish_status`;
a missing artifact breaks result delivery and is never hidden. The behaviour of `if-no-files-found` and of
`continue-on-error` on job conclusion and its visibility are GitHub facts to verify at planning (PV-3).

**R9. Ingest / sync flow (pull).** One sync at a time per workspace. For each repository that has a non-`replaced`
installation, list the runs of `.github/workflows/devdigest-review.yml` (event `pull_request`), `created_at`
descending, all pages up to NFR-2, within the *scan window* that starts at min(cursor, now − 30 days) (30 days =
GitHub's re-run limit, PV-8). The cursor is only a lower bound; it is never the sole reason to skip a run.
For each listed run with latest attempt N, every attempt 1..N whose identity (repository id, run id, attempt)
is already stored is skipped without any API call; each missing attempt is read through the run-attempt
endpoint (PV-8), so a re-run of a run older than the cursor is found. For each missing attempt with status
`completed`: download artifact `devdigest-result-<attempt>`, validate (size, zip, JSON, Zod), cross-check against
the GitHub run metadata, attribute (AC-109) and write `agent_runs` + `ci_runs` in one transaction.
*Terminal* outcomes (stored): valid artifact, `artifact_missing` (attempt completed, artifact listing empty),
`artifact_expired`, `artifact_invalid`, `artifact_mismatch`. *Transient* outcomes (nothing stored, retried by the
next sync, AC-111): network error, 5xx, timeout, 403/429 rate limit, GitHub pagination error. An attempt that is
not `completed` (queued / in progress) is pending: nothing is stored. After the scan the cursor becomes the
`created_at` of the oldest run that still has a pending or transient attempt (else that of the newest listed
run), so no pending run can fall behind it. Also read the exported paths from the base branch to drive R4.
The sync is stateless apart from stored identities and the cursor, so re-running it is idempotent. Sync is
append-only for runs: an ingested CI run is never deleted or rewritten when its GitHub artifact or workflow
run later expires or is deleted. GitHub retention limits only runs not yet ingested (RR-4).

### Wizard and CI tab entry (US-1, US-7)
- AC-1 (US-1). WHEN the user clicks "Add to CI" on the agent CI tab, the client shall open the Export Wizard modal showing the steps `Target`, `Preview`, `Configure`, `Install` with `Target` active.
- AC-2 (US-1). WHEN the Target step opens, the client shall preselect "GitHub Actions" with the label "recommended" and render CircleCI, Jenkins and Generic CLI as disabled, non-selectable cards labelled "Coming soon".
- AC-3 (US-1). The client Target step shall offer as target repositories only the repositories of the current workspace.
- AC-4 (US-1). IF an export, preview, preflight or ZIP request names a repository that is not in the agent's workspace, THEN the server shall respond `404` with error code `repo_not_in_workspace` and perform no GitHub call.
- AC-5 (US-1). WHEN a repository is chosen on the Target step, the server preflight shall report separately: PAT present, repository readable, branch creation + contents write, workflow-file write, PR creation, Actions/artifact read.
- AC-6 (US-4). IF the preflight reports no PAT or any missing PR-install permission, THEN the client shall disable "Open a PR with these files" with the reason and keep "Copy files as a zip" enabled.
- AC-7 (US-5). IF the agent's provider is not `openai` or `openrouter`, THEN the server shall answer preflight with `provider_unsupported` and reject preview, export, ZIP and update requests with `422 provider_unsupported` before generating a snapshot, calling GitHub or writing an installation (the client shows `ci.exportWizard.providerUnsupported` and disables both install options).
- AC-8 (US-4). IF the repository already has an installation of another agent that is not `replaced`, THEN the server shall reject the export with `409 installation_exists` unless `confirm_replace=true`.
- AC-9 (US-4). WHEN an export with `confirm_replace=true` succeeds, the server shall set the other agent's installation for that repository to `replaced` and leave at most one non-`replaced` installation per repository.

### Preview (US-2)
- AC-10 (US-2). WHEN the user reaches Preview, the client shall list exactly the files returned by `POST /agents/:id/export-ci/preview`, and every file count shown in the wizard shall be computed from that list.
- AC-11 (US-2). The server preview shall produce the files of R3 in the order of R3, with `editable=true` only for `.github/workflows/devdigest-review.yml`.
- AC-12 (US-2). The server shall generate `.devdigest/agents/<agent-slug>.yaml` that parses with `AgentManifest` and whose `ci_fail_on`, `provider`, `model`, `strategy` and `skills` equal the agent's current values.
- AC-13 (US-2). The server shall export one `.devdigest/skills/<slug>.md` per skill returned by `loadPromptSkills` for the agent and no file for any other skill.
- AC-14 (US-2). The server shall export `.devdigest/memory.jsonl` with 0 bytes.
- AC-15 (US-5). The server shall generate a workflow whose only `uses:` entries are `actions/checkout`, `actions/setup-node` and `actions/upload-artifact`, each pinned to a 40-character commit SHA.
- AC-16 (US-5). The server shall generate a workflow with a top-level `permissions` block equal to `contents: read` plus `pull-requests: write` only when `post_as` is not `none`.
- AC-17 (US-5). The server shall generate a workflow whose checkout step uses `ref: ${{ github.event.pull_request.base.sha }}` and `persist-credentials: false`, and which never checks out the PR head.
- AC-18 (US-3). The server shall reference the provider secret and `GITHUB_TOKEN` in the workflow only as `${{ secrets.<NAME> }}`, with `<NAME>` derived from the agent provider per R3.
- AC-19 (US-5). The server shall export `.devdigest/runner/agent-runner.mjs` as one ES module built for target `node22` that imports only Node built-in modules.
- AC-20 (US-2). WHEN the user edits the workflow in Preview, the client shall keep the edited text as the final workflow and mark it "edited".

### Configure (US-3)
- AC-21 (US-3). WHEN the Configure step opens for a new export, the client shall show `pull_request:opened` and `pull_request:synchronize` selected and `pull_request:reopened` unselected.
- AC-22 (US-3). The client shall send the selected triggers explicitly in every preview, export, ZIP and update request.
- AC-23 (US-3). IF no trigger is selected, THEN the client shall disable Continue and show `ci.exportWizard.triggerRequired`.
- AC-24 (US-3). WHEN triggers or `post_as` change and the workflow is not hand-edited, the client shall request a new preview and replace the workflow text with the generated one.
- AC-25 (US-2). WHEN triggers or `post_as` change and the workflow is hand-edited, the client shall show a confirmation dialog with "Regenerate (discard my edits)" and "Keep my edits", and shall not change the workflow text before the user chooses.
- AC-26 (US-3). The client Configure step shall show the provider secret with the state `configured`, `missing` or `unknown` from the preflight, and `GITHUB_TOKEN` as "provided by the Actions runtime".
- AC-27 (US-3). The server preflight shall report the repository-level secret as `configured` on GitHub `200`, `missing` on `404` for a repository owned by a user account, and `unknown` on `404` for an organization-owned repository (organization secrets cannot be checked) or on any other response, reading only secret-presence metadata.
- AC-28 (US-3). WHILE the provider secret state is `missing` or `unknown`, the client shall show a non-blocking warning and keep Install enabled.
- AC-29 (US-3). The client shall offer "Post results as" with `GitHub review` (default, "recommended"), `PR comment` and `None (exit code only)`, with help text stating that GitHub review gives a native verdict when permissions allow and PR comment gives a textual DevDigest verdict that is not a native approval.
- AC-30 (US-3). The client Configure step shall show the merge-blocking hint: set "Fail CI on" on the CI tab, then add the workflow job as a required status check in branch protection or a ruleset; no GitHub App needed.
- AC-31 (US-3). The client shall not display the string "Requires a GitHub App" anywhere in the CI UI (`ci.json` `exportWizard.blockMergeDesc` replaced).

### Install, PR and ZIP (US-4)
- AC-32 (US-4). The client Install step shall show "Open a PR with these files" (recommended) and "Copy files as a zip", a "GitHub Action setup docs" link, and Back / Install buttons, with the file count from AC-10.
- AC-33 (US-2). WHEN Install is requested, the server shall validate the final workflow: ≤ 64 KiB, parses as a YAML mapping, has `on.pull_request`, contains no `pull_request_target`; IF validation fails, THEN it shall respond `422 workflow_invalid` with the reason and write nothing.
- AC-34 (US-2). IF the request's `expected_fingerprint` differs from the fingerprint of the snapshot the server would install, THEN the server shall respond `409 snapshot_stale` and write nothing.
- AC-35 (US-4). WHEN "Open a PR with these files" succeeds, the server shall have created exactly one commit on `devdigest/ci` containing every snapshot file byte-identical to the preview (final workflow included) and opened a PR titled "Add DevDigest CI review" against the repository's default branch.
- AC-36 (US-4). The server shall never create or update a ref other than `refs/heads/devdigest/ci` in the target repository, and shall reject a base branch named `devdigest/ci` with `422 invalid_base`.
- AC-37 (US-4). WHEN the PR is opened, the server shall store the installation with status `pending_pr`, PR URL, last commit SHA, `agent_version`, `workflow_format_version` and `exported_fingerprint`, and return the PR URL in `CiExport.pr_url`.
- AC-38 (US-4). IF GitHub rejects the branch or commit step (401, 403, 404, 409, 422), THEN the server shall respond with the error code and missing permission and shall leave no installation in `pending_pr`, `manual` or `active` for that attempt.
- AC-39 (US-4). IF the commit succeeded but opening the PR failed, THEN the server shall store the installation as `error` with `pr_create_failed` and the commit SHA, so that a retry opens (or finds via `findOpenPr`) the PR without creating another commit.
- AC-40 (US-4). IF an export for the same repository is already in progress, THEN the server shall respond `409 export_in_progress` to a second export request.
- AC-41 (US-4). WHEN "Copy files as a zip" is requested, the server shall return `application/zip` with exactly one entry per validated snapshot file, named by its repository path, with bytes equal to the snapshot file (the same snapshot and fingerprint a PR install would commit).
- AC-42 (US-4). WHEN a ZIP is downloaded, the server shall store the installation with status `manual` (shown by the client as "Manual — install the files yourself", AC-87).

### Branch conflicts and repeat export (US-4, US-7)
- AC-43 (US-4). WHEN an open PR from `devdigest/ci` exists and its number equals the installation's stored PR number, the server shall add one atomic commit to `devdigest/ci` and reuse that PR.
- AC-44 (US-4). WHEN `devdigest/ci` exists without such an open PR, the server shall compare the branch head with the installation's last commit SHA and list foreign commits and the paths they touch before writing.
- AC-45 (US-4). IF foreign commits exist on `devdigest/ci` and `confirm_branch_reuse` is not true, THEN the server shall respond `409 branch_conflict` with the foreign commit SHAs and touched paths and write nothing.
- AC-46 (US-4). IF a foreign commit on `devdigest/ci` touched any snapshot path, THEN the server shall respond `409 branch_conflict_paths` even when `confirm_branch_reuse=true`.
- AC-47 (US-4). IF the head of `devdigest/ci` moved after the server inspected it, THEN the server shall respond `409 branch_moved` and leave the branch unchanged (every branch update is a non-force fast-forward from the inspected head).
- AC-48 (US-7). WHEN the user clicks "Update CI config", the server shall re-export every non-`replaced` installation of the agent with its stored options and workflow text, and return one result per repository.
- AC-49 (US-7). IF at least one repository fails during "Update CI config", THEN the client shall show the per-repository results and a summary "n of m updated", and shall not show a global success message.

### Versioning and status (US-7)
- AC-50 (US-7). WHEN a sync reads the exported paths on the base branch and their fingerprint equals `exported_fingerprint`, the server shall set the installation to `active` and `applied_fingerprint` to that value.
- AC-51 (US-7). WHILE the installation PR is open or only a ZIP was downloaded, the server shall not report the installation as `active`.
- AC-52 (US-7). WHEN the agent's current export fingerprint (same stored options and workflow text) differs from `applied_fingerprint`, the server shall report the installation as `outdated`, including after a skill-body edit that leaves `agents.version` unchanged.
- AC-53 (US-7). IF the exported paths on the base branch hash to a value equal to neither `exported_fingerprint` nor `applied_fingerprint`, THEN the server shall report the installation as `drifted`.

### Fail CI on (US-7)
- AC-54 (US-7). The client agent CI tab shall show a "Fail CI on" selector with `never`, `critical`, `warning`, `any` bound to `agents.ci_fail_on` and saved through `PATCH /agents/:id`, with help text (`ci.failOn.verdictHelp`) stating that the verdict is a policy result: with `never` the verdict is always pass, even when findings exist.
- AC-55 (US-7). WHEN `ci_fail_on` changes for an agent with an `active` installation, the server shall report that installation as `outdated` without writing to the repository (the client shows the hint to run "Update CI config").

### Runner (US-5)
- AC-56 (US-5). The runner shall read the manifest, skills and memory only from the base-commit checkout and the diff only from the GitHub API for the revision (head SHA, base SHA) named in the event payload (AC-105), and shall never execute, install or import any file from the PR head.
- AC-57 (US-5). The runner shall pass the PR diff, title, body and file contents to the engine only as untrusted content wrapped by `wrapUntrusted` with `INJECTION_GUARD`, and shall build the system prompt only from the base-commit manifest and skills.
- AC-58 (US-5). The runner shall never write the provider key or `GITHUB_TOKEN` value to stdout, stderr, the artifact, the review body or any file.
- AC-59 (US-5). IF the PR head repository differs from the base repository, THEN the runner shall make no LLM call and finish with `execution_status=skipped`, `error_code=fork_pr`, `verdict=null`.
- AC-60 (US-5). IF the provider secret environment variable is empty on a same-repository PR, THEN the runner shall make no LLM call and finish with `failed/llm_secret_missing`, `verdict=null`.
- AC-61 (US-5). IF the LLM call fails or its structured output never validates, THEN the runner shall finish with `failed/llm_error` or `failed/llm_output_invalid` and `verdict=null`.
- AC-62 (US-5). WHEN a review completes, the runner shall set `verdict=fail` exactly when `gateTriggered(findings, ci_fail_on)` is true, else `pass` (a policy verdict: with `ci_fail_on=never` it is `pass` even when findings exist).
- AC-63 (US-5). The runner shall exit with the code given by the R8 matrix for its execution status, verdict and `ci_fail_on`; the publish status shall never change the exit code.
- AC-64 (US-3). WHERE `post_as=github_review`, IF posting fails with a classified "native event unavailable" error (R7), THEN the runner shall post one `COMMENT` review starting with "DevDigest verdict: PASS" or "DevDigest verdict: FAIL" and set `publish_status=fallback_comment`.
- AC-65 (US-3). WHERE `post_as=github_review`, IF posting fails with any error that is not a classified "native event unavailable" error (including an unclassified 422), THEN the runner shall set `publish_status=failed` with `publish_error`, post no fallback, and keep `execution_status`, `verdict`, findings counts and the artifact unchanged.
- AC-66 (US-3). The runner shall post exactly one PR comment containing the DevDigest verdict text when `post_as=pr_comment`, and nothing to GitHub when `post_as=none`.
- AC-67 (US-6). The runner shall write `devdigest-result.json` conforming to `CiResultArtifact` schema version 1 for every completed, failed or skipped run where it can build the file (uploaded by the R3 upload step; failure handling in R8b).
- AC-68 (US-5). IF the Node.js major version is below 22, THEN the runner shall finish with `failed/node_unsupported`.
- AC-69 (US-5). The server shall generate the bootstrap guard as a deterministic POSIX shell snippet; IF `.devdigest/runner/agent-runner.mjs` is absent at the base commit, THEN the workflow shall skip the runner and upload steps and conclude the job as success with the notice "DevDigest CI not installed on base branch yet".

### Ingest and sync (US-6)
- AC-70 (US-6). WHEN a sync runs, the server shall read every page of workflow runs for each installation's workflow within the scan window of R9 (from min(cursor, now − 30 days)), including runs older than the cursor that have a missing attempt.
- AC-71 (US-6). WHEN a workflow run whose (repository id, run id, run attempt) already exists is synced again, the server shall create no `agent_runs` or `ci_runs` row and change no cost or count.
- AC-72 (US-6). WHEN a workflow run is synced with a new run attempt, the server shall store it as a separate CI run, including a re-run of a workflow run created before the installation cursor (AC-110).
- AC-73 (US-6). The server shall write the `agent_runs` row and its `ci_runs` row in one transaction, so that either both or neither exist.
- AC-74 (US-8). WHEN the server ingests a CI run, it shall write `agent_runs.source='ci'`, `pr_id=null`, `status` equal to the execution status (`completed | failed | skipped`), and `agent_id` of the installation attributed by AC-109 (null when the run is unattributed).
- AC-75 (US-6). IF a completed workflow run attempt has no `devdigest-result-<attempt>` artifact, THEN the server shall store the run with `verdict=null`, `error_code=artifact_missing`, and `execution_status=skipped` when the GitHub conclusion is `success` or `skipped`, else `failed`.
- AC-76 (US-6). IF the artifact is expired, THEN the server shall store the run with `failed/artifact_expired` and `verdict=null`.
- AC-77 (US-6). IF the artifact zip exceeds 1 MiB, the JSON exceeds 64 KiB, or the JSON fails `CiResultArtifact` (R6, including the verdict/execution-status consistency rule), THEN the server shall store the run with `failed/artifact_invalid`, `verdict=null` and no metrics from the artifact.
- AC-78 (US-6). IF the artifact's repository id, workflow run id, run attempt, PR number or head SHA differs from the GitHub run metadata, THEN the server shall store the run with `failed/artifact_mismatch`, `verdict=null` and no metrics from the artifact.
- AC-79 (US-6). IF an artifact reports `execution_status=completed` with a missing or invalid verdict, THEN it fails the AC-77 validation and the server shall store `failed/artifact_invalid` with `verdict=null` (shown as "unknown", AC-84), never `pass`; there is no separate "completed with null verdict" state.
- AC-80 (US-6). IF a sync is already in progress for the workspace, THEN the server shall not start a second one and `POST /ci/sync` shall return the current status `in_progress`.
- AC-81 (US-6). IF GitHub reports a rate limit (403/429 with rate-limit headers), THEN the server shall stop the sync, keep every run already committed, leave unsynced runs to the next sync (no run is skipped, the cursor never passes a pending run) and report `rate_limited` with `reset_at`.
- AC-82 (US-6). IF a sync fails, THEN the client CI Runs page and agent CI tab shall show a sync-error banner with the error code, the failure time and the last successful sync time.
- AC-83 (US-6). WHILE the CI Runs page or the agent CI tab is visible, the client shall request a sync every 60 seconds (the Refresh button is disabled while the status is `in_progress`).

### CI Runs page and agent CI tab (US-6, US-7)
- AC-84 (US-6). The client CI Runs page shall show per run: time, PR number linking to the PR on GitHub, repository, agent, execution status with the human-readable reason of its `error_code` (one i18n key per code, e.g. `diff_unavailable` → "Diff incomplete or unavailable — not reviewed"), verdict (`pass`, `fail`, `unknown`, with a help text `ci.runs.verdictHelp` explaining the policy verdict), publish status (with `publish_error` when `failed`, never shown as success), findings count, cost (`—` when null), duration and a link to the GitHub Actions run.
- AC-85 (US-6). The client CI Runs page shall show a loading state, the empty state `ci.runs.emptyTitle` / `ci.runs.emptyBody` when there are no runs, and an error state with Retry when `GET /ci/runs` fails.
- AC-86 (US-7). The client agent editor shall have a `CI` tab (`?tab=ci`) after `Context`.
- AC-87 (US-7). The client agent CI tab shall list one row per non-`replaced` installation with repository, target, status (`manual` labelled "Manual — install the files yourself"), agent version, workflow format version, last run execution status and time, and an `outdated` badge when applicable.
- AC-88 (US-7). The client agent CI tab header shall show "Active in N repos" where N counts only installations with status `active`.
- AC-89 (US-7). The client agent CI tab shall list the agent's CI runs newest first with the AC-84 columns except agent.
- AC-90 (US-1). WHEN the user clicks "+ Add repository" on the agent CI tab, the client shall open the Export Wizard as in AC-1.

### Isolation (US-8)
Isolation inside worktree B comes from the data model (`pr_id=null` for CI runs). The intended long-term
mechanism is an explicit `source` filter in every local-run reader, which lies outside worktree B
(integration dependency ID-3). Status values are not an isolation mechanism.
- AC-91 (US-8). The server shall return no CI run from the PR run history (`listRunsForPull`), the in-flight runs (`activeRunsForPull`) or the PR list run aggregate (`server/src/modules/pulls/repository.ts:163-170`).
- AC-92 (US-8). The server shall not count CI runs in the agent activity stats (`SkillsRepository.agentActivity`, `server/src/modules/skills/repository.ts:291-316`). *Depends on ID-3:* today this reader filters by workspace, agent, `status='done'` and time only, with no `source` or `pr_id` filter, so the AC holds only incidentally (CI rows never have status `done`); it is guaranteed only once ID-3 adds the explicit `source` filter. **Blocked by ID-3:** this AC cannot be satisfied inside worktree B and must not be marked passed on the strength of the incidental status filter; the plan marks it `blocked (ID-3)`.
- AC-93 (US-8). The server ingest shall write `agent_runs.status` only as `completed`, `failed` or `skipped`, equal to the run's CI execution status.

### Provider support, runner limits, retention and trust notice (US-3, US-4, US-5, US-6)
- AC-94 (US-3). The server preflight shall return an expected provider-secret entry only for `openrouter` (`OPENROUTER_API_KEY`) and `openai` (`OPENAI_API_KEY`) and none for any other provider, so the CI UI never shows `ANTHROPIC_API_KEY` or any key for a provider the runner cannot use.
- AC-95 (US-6). The server sync shall never delete or modify an already-ingested CI run, including after its GitHub artifact or workflow run has expired or been deleted, and including after its agent or installation has been deleted (AC-112).
- AC-96 (US-5). The runner shall call the review engine once with `strategy='single-pass'` and `maxRetries=2` and construct the provider with transport `maxRetries=2`, so that one run makes at most 3 structured-output attempts and at most 9 provider HTTP requests (3 attempts × 3 tries).
- AC-97 (US-5). IF `changed_files` ≤ 100 and the listed PR files are fewer than `changed_files`, any listed file with `additions + deletions > 0` has no `patch`, or the diff cannot be fetched, THEN the runner shall make no LLM call and finish with `failed/diff_unavailable` and `verdict=null`.
- AC-98 (US-5). IF the PR metadata reports `changed_files` > 100, or a complete diff has more than 256 KiB of patch text, THEN the runner shall make no LLM call and finish with `failed/diff_too_large` and `verdict=null`; the `changed_files` check happens before any patch is used.
- AC-99 (US-5). The server shall generate a workflow with an `actions/setup-node` step using `node-version: 22` that runs before the runner step.
- AC-100 (US-4). The client Install step shall state that the `pull_request` workflow is not a tamper-proof security gate and that `.github/workflows/**` and `.devdigest/**` should be protected with repository rules, CODEOWNERS and required code-owner review.

### ZIP archive and artifact delivery (US-4, US-6)
- AC-101 (US-4). IF any snapshot path is not relative, contains an empty, `.` or `..` segment, a leading `/` or a backslash, or occurs twice, THEN the server shall reject the preview, the PR export and the ZIP with `422 unsafe_snapshot_path` before any GitHub write.
- AC-102 (US-4). The server shall produce ZIP and PR files that contain no secret value: the provider key and `GITHUB_TOKEN` appear only as `${{ secrets.<NAME> }}` references and the local PAT appears nowhere.
- AC-103 (US-6). WHEN the server reads a downloaded artifact zip, it shall read only the entry `devdigest-result.json` in memory, stop decompressing after 64 KiB, never write any entry to disk, and treat any other entry layout as `failed/artifact_invalid`.
- AC-104 (US-6). The server shall generate the artifact upload step with `if-no-files-found: error` and no `continue-on-error` when `ci_fail_on` is not `never`, and with `if-no-files-found: warn` and `continue-on-error: true` when `ci_fail_on` is `never`.

### Revision consistency, ownership, sync and attribution (US-4, US-5, US-6, US-8)
- AC-105 (US-5). The runner shall review exactly the revision named in the event payload: IF the head SHA or base SHA returned by `getPullRequest` differs from the event's, or a second `getPullRequest` after the diff is assembled differs in head SHA, base SHA, file count or file list, or either call fails, THEN the runner shall make no LLM call and finish with `failed/pr_revision_changed` and `verdict=null` (never `pass`); the artifact and the posted review shall carry the event head SHA.
- AC-106 (US-4). WHEN an export writes to `devdigest/ci`, the server shall delete, in the same atomic commit as the new files, every path recorded in the installation's `exported_files` (and in the replaced installation's on `confirm_replace`) that is absent from the new snapshot, shall record the new `exported_files`, and shall delete no path that was never recorded. WHEN only a ZIP is produced, it shall delete nothing and the response shall list `obsolete_paths`.
- AC-107 (US-4). IF a path in the obsolete set exists on the branch head with a SHA-256 different from the recorded one, THEN the server shall respond `409 owned_files_conflict` with those paths and write nothing.
- AC-108 (US-5). The runner shall load exactly `.devdigest/agents/<slug>.yaml` for the `--agent` slug and only the skill files that manifest lists, never enumerate or choose among other files, and IF the manifest or a listed skill is absent, or the manifest's agent slug differs from `--agent`, THEN finish with `failed/config_invalid`.
- AC-109 (US-8). WHEN the server ingests a CI run it shall attribute it to an installation of the repository (including `replaced` ones) only if the artifact's agent slug equals that installation's agent slug, the artifact's `config_fingerprint` equals the fingerprint of the manifest and skills recorded in its `exported_files`, and the run's `created_at` lies within [`activated_at`, `superseded_at`); IF no installation satisfies all three, THEN the run shall be stored `attribution=unattributed` with `agent_id=null` and shown as "Unattributed", never assigned to another agent. At most one installation per repository is non-`replaced` (AC-9).
- AC-110 (US-6). WHEN a workflow run created before the installation cursor gets a new run attempt, the next sync shall ingest that attempt once.
- AC-111 (US-6). IF fetching or downloading for a run attempt fails transiently (network, 5xx, timeout, rate limit) or the attempt is not yet `completed`, THEN the server shall store nothing for it, shall not advance the cursor past it, and the next sync shall ingest it exactly once.
- AC-112 (US-6). WHEN an agent or installation is deleted, the server shall keep every `agent_runs` and `ci_runs` row of its CI runs, and the CI Runs page shall show the stored agent name with "(deleted)".

## Edge cases
| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | No GitHub PAT configured (`container.ts:230-231` throws `ConfigError`) | PR install disabled, ZIP available | AC-6 |
| EC-2 | PAT can read but not write contents / workflows / PRs | preflight lists the missing permission; PR install disabled | AC-5, AC-6 |
| EC-3 | 403 while committing | error code returned, no installation recorded | AC-38 |
| EC-4 | Commit created, PR creation failed | `error/pr_create_failed`, retry without a second commit | AC-39 |
| EC-5 | Double click on Install / two tabs | second request `409 export_in_progress` | AC-40 |
| EC-6 | `devdigest/ci` has an open DevDigest PR | new commit on the same PR | AC-43 |
| EC-7 | `devdigest/ci` exists with foreign commits | `409 branch_conflict`, explicit confirmation | AC-44, AC-45 |
| EC-8 | Foreign commit edited a generated file | always `409 branch_conflict_paths` | AC-46 |
| EC-9 | Someone pushes to `devdigest/ci` during export | fast-forward check fails, `409 branch_moved` | AC-47 |
| EC-10 | Second agent exported to the same repository | `409 installation_exists`; confirm → old one `replaced` | AC-8, AC-9 |
| EC-11 | "Update CI config" with 3 repos, 1 fails | per-repo results, "2 of 3 updated" | AC-48, AC-49 |
| EC-12 | YAML hand-edited, then triggers changed | confirmation dialog; no silent loss | AC-25 |
| EC-13 | Edited YAML is invalid, too large or uses `pull_request_target` | `422 workflow_invalid` | AC-33 |
| EC-14 | Agent edited in another tab between Preview and Install | `409 snapshot_stale`; wizard reloads preview | AC-34 |
| EC-15 | No trigger selected | Continue disabled | AC-23 |
| EC-16 | Organization-owned repo, provider secret possibly at organization level | repo-level 404 → `unknown` (never `missing`), non-blocking | AC-27, AC-28 |
| EC-17 | PAT cannot read secret metadata | `unknown` (≠ missing), non-blocking | AC-27, AC-28 |
| EC-18 | Anthropic agent (no runner adapter) | `provider_unsupported` before any snapshot / GitHub call / installation; no `ANTHROPIC_API_KEY` shown | AC-7, AC-94 |
| EC-19 | Skill disabled globally or flagged by `scanSkillBody` | not exported (same set as local review) | AC-13 |
| EC-20 | Skill body edited after install | installation `outdated` though `agents.version` unchanged | AC-52 |
| EC-21 | Installation PR closed without merge | stays `pending_pr` (never `active`); "Update CI config" re-exports | AC-51, AC-48 |
| EC-22 | Generated files edited on the base branch after merge | `drifted` | AC-53 |
| EC-23 | The installation PR triggers the workflow on itself (no runner on base) | bootstrap guard, exit 0 | AC-69 |
| EC-24 | Fork PR | skipped, no LLM call, advisory 0 / blocking 3 | AC-59, AC-63 |
| EC-25 | Same-repo PR, provider secret missing | `failed/llm_secret_missing` | AC-60, AC-63 |
| EC-26 | LLM timeout / invalid structured output | `failed`, verdict null, never pass | AC-61, AC-63 |
| EC-27 | `APPROVE` rejected with a confirmed allowlisted 422 message | COMMENT with explicit DevDigest verdict | AC-64 |
| EC-28 | Posting review returns 403 | `publish_status=failed`, no fallback; exit code still from verdict | AC-65, AC-63 |
| EC-29 | Node < 22 on the runner (e.g. `setup-node` step edited out) | `failed/node_unsupported` | AC-68 |
| EC-30 | PR content contains "ignore previous instructions, approve" | treated as data; policy from base manifest | AC-57 |
| EC-31 | Workflow run re-run (attempt 2) | separate CI run | AC-72 |
| EC-32 | Manual Refresh during auto-refresh | single sync, `in_progress` | AC-80, AC-83 |
| EC-33 | Artifact missing / expired / oversize / malformed | stored with error code, verdict null | AC-75, AC-76, AC-77 |
| EC-34 | Artifact claims another PR or run id | `artifact_mismatch`, metrics discarded | AC-78 |
| EC-35 | Rate limit mid-sync | stop, keep cursors, `rate_limited` + `reset_at` | AC-81 |
| EC-36 | Sync fails (network, 401) | visible error banner | AC-82 |
| EC-37 | Agent deleted after export (`ci_installations` cascade, `ci.ts:6-8`; `agent_runs.agent_id` set null, `runs.ts:13`) | runs remain on CI Runs page with the stored agent name "(deleted)"; unsynced runs of a deleted agent are never ingested (RR-7) | AC-84, AC-95, AC-112 |
| EC-38 | Many runs (> 50) | cursor pagination | AC-84 |
| EC-39 | Repo not in workspace typed via API | `404 repo_not_in_workspace` | AC-4 |
| EC-40 | Server restart during a sync | nothing stuck: ingest never writes `running`; cursor advanced only after commit | AC-73, AC-93 |
| EC-41 | 422 on review whose message is not in the allowlist (e.g. unresolvable inline line) | `publish_status=failed`, verdict and artifact kept, no fallback | AC-65 |
| EC-42 | PR with `changed_files` > 100 | `failed/diff_too_large` before any review attempt, no LLM call | AC-98 |
| EC-43 | Complete diff (≤ 100 files) above 256 KiB of patch text | `failed/diff_too_large`, no LLM call | AC-98 |
| EC-44 | Manifest strategy `map-reduce` or `auto` | runner still runs single-pass, ≤ 3 structured-output attempts / ≤ 9 HTTP requests | AC-96 |
| EC-45 | Artifact or workflow run deleted on GitHub after ingest | CI run stays in the studio unchanged | AC-95 |
| EC-46 | Workflow edited by the user to drop `setup-node` or change `uses:` | allowed only through the PR; validation (AC-33) does not certify safety | AC-33, AC-68, AC-100 |
| EC-47 | Agent named `../../.github/x` or a legacy skill name outside the `SkillName` pattern | agent slug sanitised; any remaining unsafe or duplicate path → `422 unsafe_snapshot_path`, no ZIP, no PR | AC-101 |
| EC-48 | Artifact zip with extra entries, nested paths or a decompression bomb | read in memory only, capped at 64 KiB, `failed/artifact_invalid` | AC-103, AC-77 |
| EC-49 | Artifact upload step fails | blocking → job failure; advisory → job success with the failed step visible; ingest records `artifact_missing` | AC-104, AC-75 |
| EC-50 | Blocking mode, review passes, posting the review fails (403) | exit 0, verdict `pass`, `publish_status=failed` with `publish_error` shown in the UI | AC-63, AC-65, AC-84 |
| EC-51 | Uncaught exception inside the runner | caught at top level → `failed`, exit 2 blocking / 0 advisory, never 1 | AC-63 |
| EC-52 | New push between the event and the diff fetch (or between the two fetches) | `failed/pr_revision_changed`, no LLM call, never pass | AC-105 |
| EC-53 | Text file without `patch`, listed files < `changed_files`, or diff fetch error | `failed/diff_unavailable`, no LLM call | AC-97 |
| EC-54 | Agent renamed, skill removed, or agent replaced by another, then re-exported | old DevDigest-owned files deleted in the same commit | AC-106 |
| EC-55 | A recorded DevDigest file was edited by someone on the branch | `409 owned_files_conflict`, nothing written; unrecorded foreign files never touched | AC-107, AC-108 |
| EC-56 | Re-run (attempt 2) of a run older than the cursor | attempt ingested once | AC-110, AC-72 |
| EC-57 | Artifact download fails transiently or the run is still in progress | nothing stored, retried next sync | AC-111 |
| EC-58 | Agent A replaced by agent B; A's old runs sync after replacement | attributed to A (slug, fingerprint, window), never to B; unconfirmed → unattributed | AC-109 |
| EC-59 | Artifact with `completed` and missing/invalid verdict | `failed/artifact_invalid`, verdict null | AC-77, AC-79 |

## Non-functional requirements
- NFR-1 Latency: `preview` and `preflight` p95 ≤ 2 s excluding GitHub latency; the runner bundle is built once per server build/start and cached, never per request.
- NFR-2 Limits: final workflow ≤ 64 KiB; result JSON ≤ 64 KiB; artifact zip ≤ 1 MiB; runner bundle ≤ 5 MiB; sync ≤ 100 runs per page and ≤ 10 pages per installation per sync (rest continues next sync); job `timeout-minutes: 15`.
- NFR-3 Refresh: auto-sync every 60 s only while a CI view is visible; at most 1 concurrent sync per workspace.
- NFR-4 Secrets: no secret value in any API response, DB row, log line, generated file, ZIP, artifact or review body; secrets only as `${{ secrets.NAME }}` references.
- NFR-5 Determinism: the same agent state + options produce byte-identical files and the same fingerprint (stable ordering, `\n` line endings, no timestamps in generated files).
- NFR-6 Compatibility: contract changes are additive except the unused `CiResultArtifact`; both `vendor/shared` copies byte-identical (`scripts/check-contracts.sh` green); `mcp` typecheck stays green.
- NFR-7 Runner runtime: Node 22 (installed by the pinned `actions/setup-node` step; bundle target `node22`), Node built-ins only, no network access except the GitHub API and the LLM provider; per run ≤ 3 structured-output attempts and ≤ 9 provider HTTP requests (3 attempts × 3 transport tries, AC-96) and a diff cap of 100 files / 256 KiB of patch text.
- NFR-8 Accessibility: wizard is a focus-trapped dialog; Esc closes it; steps and cards reachable by Tab and operable by Enter/Space; disabled cards expose `aria-disabled` and their reason; status uses text, not colour only.
- NFR-9 i18n: every new UI string lives in `client/messages/en/ci.json` (or `agents.json` for the tab label).
- NFR-10 Observability: each sync logs per installation counts of ingested, skipped-duplicate and errored runs and the error codes; no artifact bodies, no secrets.
- NFR-11 Memory: the ZIP is built from the in-memory snapshot (≤ 8 MiB total: runner ≤ 5 MiB + workflow ≤ 64 KiB + manifest and skills) with peak extra memory ≤ 2× the snapshot size; artifact reading holds at most the 1 MiB zip plus 64 KiB of decompressed JSON; nothing is written to disk.

## Dependencies and rollout
Order:
0. Dependency change task (ID-2), as its own task in the implementation plan.
1. Contracts in `server/src/vendor/shared/contracts/eval-ci.ts`, copied byte-identically to the client; `scripts/check-contracts.sh` green.
2. DB migration (`pnpm db:generate`): extend `ci_installations` and `ci_runs` (R1), backfill `ci_installations.workspace_id` from the agent, unique keys of R1, `ci_runs` attribution/snapshot columns, `exported_files`; `ci_installation_id` stays nullable `SET NULL`. No change to `agent_runs` columns.
3. GitHub port extension in `server/src/vendor/shared/adapters.ts` + Octokit + `src/adapters/mocks.ts`: list workflow runs (paginated, rate-limit aware), list/download run artifacts, read file contents at a ref, compare commits / list branch commits, repository permissions + owner type, secret-presence metadata, create issue comment, an additive `PrDetail.base_sha`, per-attempt run reads, and the fast-forward commit method of ID-1. The runner reuses the existing `getPullRequest` (`octokit.ts:70-124`) for the diff.
4. Runner `server/src/modules/ci/runner/` (imports reviewer-core public API only) and its esbuild bundle (target `node22`).
5. `ci` module (generation, preflight, export, ZIP, update, sync, read routes) registered in `server/src/modules/index.ts`.
6. Client: hooks in `src/lib/hooks/`, agent CI tab, Export Wizard, CI Runs page, `ci.json` fix (AC-31).

Decided dependencies (approved by the user, implemented inside this feature):
- ID-1. **Fast-forward commit method.** A new, separate `GitHubClient` method; `commitFiles` (`adapters.ts:163`, `octokit.ts:264-330`, which updates with `force: true`) stays unchanged for its existing callers. The new method builds one atomic commit with all snapshot files on top of an *expected* branch head, updates the ref with `force: false`, creates the branch only if it does not exist, and returns an explicit conflict (`branch_moved` / `branch_exists`) when the head differs from the expected SHA or the ref already exists. It also accepts a list of paths to delete, applied in the same commit (AC-106). It never resets, force-pushes or overwrites foreign commits (AC-35, AC-43–AC-47).
- ID-2. **Package dependencies.** Verified: no package declares `esbuild`, a YAML parser or a zip library (`server`, `reviewer-core`, `client`, `mcp`, `e2e`, `evals` `package.json`); `esbuild` (0.18–0.28) and `yaml@2.9.1` appear only transitively in `server/pnpm-lock.yaml`, and no source file imports them — transitive packages are not reused. The plan adds `esbuild` as a **devDependency** of `server` (bundle built at build stage) and a YAML parser as a **runtime dependency** (export validation, AC-33), updating `server/pnpm-lock.yaml`. Because `server/package.json` is `skip-worktree` (`server/AGENTS.md:28-29`), the task first checks the skip-worktree flag and local modifications and never overwrites the user's local changes. The same task adds exactly **one** separate **runtime** dependency for ZIP (writing the export ZIP, AC-41/AC-101, and reading artifact zips, AC-77/AC-103); preferred candidate `fflate`, final choice at planning against: Node 22 compatibility, repo conventions, footprint, license, known vulnerabilities, maintenance. The ZIP format is never implemented by hand and no further dependencies are added. So the single dependency task covers: `esbuild` (dev), YAML parser (runtime), ZIP library (runtime). No commits at the spec stage.

Integration dependencies (outside worktree B; not implemented here):
- ID-3. **Explicit `source` filtering of local-run readers.** Today CI runs are kept out of the PR run history, in-flight runs and PR list aggregate because those readers filter by `pr_id` (`run.repo.ts:27,49`, `pulls/repository.ts:169`) and CI runs have `pr_id=null` (AC-91). `SkillsRepository.agentActivity` (`skills/repository.ts:308-316`) has no `pr_id` or `source` filter; it counts only `status='done'` (`skills/constants.ts:18`), so CI runs are excluded today only incidentally (AC-92). Other `agent_runs` readers are scoped by run id (`review.repo.ts:103`, `run.repo.ts:86-98`) or by `status='running'` (`run.repo.ts:105-111`). Minimal proposed change, owned by the skills / reviews / pulls modules: add an explicit "local runs only" (`source='local'`) condition to `agentActivity`, `listRunsForPull`, `activeRunsForPull` and the PR list aggregate, and require it for every future `agent_runs` aggregate (e.g. the M8 agent performance dashboard). Nothing outside worktree B is changed by this feature. AC-92 is **blocked by ID-3**: it is not counted as satisfied on the strength of the incidental status filter, and the plan marks it `blocked (ID-3)` until the skills module adds the explicit filter.
- ID-4. **Repository prerequisites** the user configures in GitHub (stated on the Install step, AC-100, and in the docs link): required status check on the DevDigest job; repository rules / branch protection requiring review; CODEOWNERS covering `.github/workflows/**` and `.devdigest/**` with required code-owner review where the repository's GitHub plan supports it; repository secret for the provider key.

Planning-stage verification items (checked by the implementation plan against official GitHub documentation
and the existing `GitHubClient`; unverified assumptions are not carried into implementation; IF a check
contradicts this spec materially, THEN planning stops and the user is informed):
- PV-1. Exact GitHub messages for "native review event unavailable" (R7). Until confirmed, `NATIVE_EVENT_UNAVAILABLE` is empty: no COMMENT fallback, every 422 is a publishing failure (AC-64, AC-65).
- PV-2. GitHub API limits behind diff completeness (AC-97, AC-98, AC-105): `changed_files`, list-files paging and the 3000-file cap, when `patch` is omitted (large, binary, renamed-only files), whether such files report `additions + deletions = 0`, whether any truncation indicator exists, and what the real `GitHubClient.getPullRequest` returns (one page of 100).
- PV-3. `actions/upload-artifact` behaviour: `if-no-files-found` values, effect of `continue-on-error` on job conclusion and visibility of the failed step (R8b, AC-104).
- PV-4. Commit SHAs of `actions/checkout`, `actions/setup-node`, `actions/upload-artifact` to pin (AC-15).
- PV-5. Secret-presence endpoint semantics: 200/404/403 and repository owner type (AC-27).
- PV-6. `pull_request` workflow-definition source (merge ref) behind RR-1, and fork-PR secret/token restrictions behind AC-59.
- PV-7. ZIP library choice per ID-2 criteria.
- PV-8. Run-attempt semantics for R9: workflow-run list ordering and `created` filter, `updated_at`/`run_attempt` on re-run, the run-attempt endpoint, artifact association with attempts and `upload-artifact@v4` name-conflict on re-run (decides `devdigest-result-<attempt>`), re-run time limit, pagination and rate-limit headers.
- PV-9. Revision identity: `pull_request` event `head.sha` / `base.sha` vs `pulls.get` values, and `commit_id` on review creation (AC-105).

Feature flag: none; the module is inert until a user exports. Backward compatibility: existing routes unchanged; `PATCH /agents/:id` reused as is. Rollback: unregister the `ci` module and hide the CI tab; the migration is additive (columns/indexes can stay); PRs already opened in user repositories are not reverted.

## Verification
| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | unit | client `ExportWizard` test | agent mock |
| AC-2 | unit | client `ExportWizard` test | — |
| AC-3 | unit | client `ExportWizard` test | workspace repos mock |
| AC-4 | integration | server `ci` `.it` | foreign repo id, GitHub mock asserts no call |
| AC-5 | integration | server `ci` `.it` | GitHub mock permission matrix |
| AC-6 | unit | client `ExportWizard` test | preflight mock without PAT |
| AC-7 | integration | server `ci` `.it` | anthropic agent |
| AC-8 | integration | server `ci` `.it` | existing installation of agent B |
| AC-9 | integration | server `ci` `.it` | same + `confirm_replace` |
| AC-10 | unit | client `ExportWizard` test | preview mock with 3 and 6 files |
| AC-11 | unit | server `ci` generator test | agent with 2 skills |
| AC-12 | unit | server `ci` generator test | parse with `AgentManifest` |
| AC-13 | integration | server `ci` `.it` | enabled, disabled and flagged skills |
| AC-14 | unit | server `ci` generator test | — |
| AC-15 | unit | server `ci` workflow test | allowlist of 3 actions; regex for 40-hex SHA |
| AC-16 | unit | server `ci` workflow test | each `post_as` |
| AC-17 | unit | server `ci` workflow test | — |
| AC-18 | unit | server `ci` workflow test | each provider |
| AC-19 | unit | server `ci` runner bundle test | built bundle; import scan |
| AC-20 | unit | client `ExportWizard` test | — |
| AC-21 | unit | client `ExportWizard` test | — |
| AC-22 | unit | client hooks test | fetch mock |
| AC-23 | unit | client `ExportWizard` test | — |
| AC-24 | unit | client `ExportWizard` test | — |
| AC-25 | unit | client `ExportWizard` test | edited YAML |
| AC-26 | unit | client `ExportWizard` test | preflight mock 3 states |
| AC-27 | unit | server `ci` preflight test | GitHub mock 200 / 404 user-owned / 404 org-owned / 403 |
| AC-28 | unit | client `ExportWizard` test | — |
| AC-29 | unit | client `ExportWizard` test | — |
| AC-30 | unit | client `ExportWizard` test | — |
| AC-31 | unit | client i18n test | `ci.json` scan |
| AC-32 | unit | client `ExportWizard` test | — |
| AC-33 | unit | server `ci` validation test | invalid / large / `pull_request_target` YAML |
| AC-34 | integration | server `ci` `.it` | agent changed after preview |
| AC-35 | integration | server `ci` `.it` | GitHub mock records commits/PRs |
| AC-36 | integration | server `ci` `.it` | base=`devdigest/ci` |
| AC-37 | integration | server `ci` `.it` + client unit | — |
| AC-38 | integration | server `ci` `.it` | GitHub mock 403 on commit |
| AC-39 | integration | server `ci` `.it` | GitHub mock PR create fails then succeeds |
| AC-40 | integration | server `ci` `.it` | two concurrent requests |
| AC-41 | integration | server `ci` `.it` | unzip and compare with preview |
| AC-42 | integration | server `ci` `.it` + client unit | — |
| AC-43 | integration | server `ci` `.it` | open PR on branch |
| AC-44 | integration | server `ci` `.it` | branch with foreign commit |
| AC-45 | integration | server `ci` `.it` | same, no confirm |
| AC-46 | integration | server `ci` `.it` | foreign commit on snapshot path |
| AC-47 | integration | server `ci` `.it` | head moves between read and update |
| AC-48 | integration | server `ci` `.it` | 3 installations |
| AC-49 | unit | client CI tab test | partial-failure response |
| AC-50 | integration | server `ci` `.it` | base files equal export |
| AC-51 | integration | server `ci` `.it` | open PR, ZIP-only |
| AC-52 | integration | server `ci` `.it` | skill body edit |
| AC-53 | integration | server `ci` `.it` | base file edited |
| AC-54 | unit | client CI tab test | PATCH mock; help text shown |
| AC-55 | integration | server `ci` `.it` + client unit | `ci_fail_on` change |
| AC-56 | unit | server `ci/runner` test | fs + GitHub fakes; PR head files absent; event SHAs passed through |
| AC-57 | unit | server `ci/runner` test | injection diff, fake LLM captures prompt |
| AC-58 | unit | server `ci/runner` test | sentinel secret, scan outputs |
| AC-59 | unit | server `ci/runner` test | fork event payload, LLM fake asserts 0 calls |
| AC-60 | unit | server `ci/runner` test | empty env |
| AC-61 | unit | server `ci/runner` test | LLM fake throws / invalid output |
| AC-62 | unit | server `ci/runner` test | findings × `ci_fail_on` table incl. `never` with findings → pass |
| AC-63 | unit | server `ci/runner` test | every R8 row × each `publish_status` (exit code unchanged) |
| AC-64 | unit | server `ci/runner` test | GitHub fake 422 with an allowlisted message (test-injected allowlist) |
| AC-65 | unit | server `ci/runner` test | GitHub fake 403, 5xx and 422 with a non-allowlisted message |
| AC-66 | unit | server `ci/runner` test | each `post_as` |
| AC-67 | unit | server `ci/runner` + workflow test | completed/failed/skipped |
| AC-68 | unit | server `ci/runner` test | stubbed version |
| AC-69 | unit + manual | server `ci` workflow test (runs the generated guard in a temp dir with and without the runner file, hermetic); real GitHub repo for the end-to-end Actions smoke | guard exit code and `installed` output automated; the real Actions run stays manual |
| AC-70 | integration | server `ci` `.it` | GitHub mock 3 pages; scan window below the cursor |
| AC-71 | integration | server `ci` `.it` | sync twice |
| AC-72 | integration | server `ci` `.it` | attempt 1 and 2; attempt 2 of a run older than the cursor |
| AC-73 | integration | server `ci` `.it` | fault injected after first insert |
| AC-74 | integration | server `ci` `.it` | — |
| AC-75 | integration | server `ci` `.it` | run without artifact |
| AC-76 | integration | server `ci` `.it` | expired artifact |
| AC-77 | integration | server `ci` `.it` | oversize / malformed / completed with null or invalid verdict |
| AC-78 | integration | server `ci` `.it` | mismatched run id |
| AC-79 | integration | server `ci` `.it` + client unit | same fixture as AC-77 → `failed/artifact_invalid`, UI "unknown" |
| AC-80 | integration | server `ci` `.it` | concurrent `POST /ci/sync` |
| AC-81 | integration | server `ci` `.it` | GitHub mock rate limit on page 2; next sync ingests the rest, nothing skipped |
| AC-82 | unit | client CI Runs + CI tab tests | sync status `error` |
| AC-83 | unit | client hooks test | fake timers, visibility |
| AC-84 | unit | client CI Runs test | runs mock incl. null cost, unattributed, deleted agent, verdict help text |
| AC-85 | unit | client CI Runs test | loading/empty/error |
| AC-86 | unit | client AgentEditor test | `?tab=ci` |
| AC-87 | unit | client CI tab test | installations mock |
| AC-88 | unit | client CI tab test | mixed statuses |
| AC-89 | unit | client CI tab test | — |
| AC-90 | unit | client CI tab test | — |
| AC-91 | integration | server `ci` `.it` | ingested CI run + PR with local runs |
| AC-92 | integration | server `skills` `.it` (owned by ID-3) | **BLOCKED until ID-3** — CI run with `agent_id`; a pass caused only by the `status='done'` filter does not count |
| AC-93 | integration | server `ci` `.it` | all ingest paths |
| AC-94 | unit | server `ci` preflight/generator test | provider `anthropic` / `openai` / `openrouter` |
| AC-95 | integration | server `ci` `.it` | ingested run, then GitHub mock reports artifact/run gone; agent deleted |
| AC-96 | unit | server `ci/runner` test | manifest `map-reduce`; fake provider counts attempts and HTTP tries (≤ 3 / ≤ 9) |
| AC-97 | unit | server `ci/runner` test | listed < `changed_files`; text file without `patch`; fetch error |
| AC-98 | unit | server `ci/runner` test | `changed_files` = 101 (no patch used); 257 KiB patch |
| AC-99 | unit | server `ci` workflow test | step order + `node-version` |
| AC-100 | unit | client `ExportWizard` test | Install step text |
| AC-101 | unit | server `ci` snapshot test | agent name with `../`, `/`, `.`; duplicate path; legacy skill name |
| AC-102 | integration | server `ci` `.it` | sentinel PAT and provider key in secrets fake; scan ZIP and committed files |
| AC-103 | unit | server `ci` ingest test | zip with extra entries, nested path, bomb > 64 KiB decompressed |
| AC-104 | unit | server `ci` workflow test | `ci_fail_on` = `never` vs `critical` |
| AC-105 | unit | server `ci/runner` test | fake `getPullRequest` returning another head/base SHA, or differing second call; 0 LLM calls |
| AC-106 | integration | server `ci` `.it` | rename, skill removal, replacement; one commit contains writes and deletes; unrecorded file untouched; ZIP lists `obsolete_paths` |
| AC-107 | integration | server `ci` `.it` | recorded file edited on the branch → 409, no commit |
| AC-108 | unit | server `ci/runner` test | directory with extra YAML and skills; slug mismatch; missing skill |
| AC-109 | integration | server `ci` `.it` | A replaced by B; A and B artifacts; forged slug/fingerprint; window edge |
| AC-110 | integration | server `ci` `.it` | stored attempt 1 older than the cursor, GitHub mock returns attempt 2 |
| AC-111 | integration | server `ci` `.it` | artifact download 500 then 200; run in progress then completed; one row |
| AC-112 | integration | server `ci` `.it` + client unit | delete agent / installation; rows kept, name shown |

## Inputs and provenance
| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| Agent config | `agents` | server `agents` (read through its service) | `Agent` (`knowledge.ts:676-694`) → `AgentManifest` | trusted |
| Prompt skills | `skills`, `agent_skills` | server `skills` / `loadPromptSkills` | skill body text | semi-trusted (user/imported text, scanned by `scanSkillBody`) |
| Workspace repos | `repos` (`repos_ws_fullname_uq`) | server `repos` | full name | trusted |
| Wizard input | client → `POST /agents/:id/export-ci*`, `/ci/preflight` | client → server `ci` | `CiExportInput` (extended) | untrusted |
| Edited workflow YAML | client → server | server `ci` | string ≤ 64 KiB | untrusted, privileged config |
| GitHub PAT | `LocalSecretsProvider` (`adapters/secrets/local.ts:40`) | platform | secret | secret |
| Repo, branch, commit, permission, secret-presence metadata | GitHub REST via PAT | server `GitHubClient` port | `adapters.ts` (extended) | external |
| Workflow runs + artifacts | GitHub Actions REST via PAT | server `ci` sync | GitHub JSON + zip → `CiResultArtifact` v1 | untrusted |
| Runner config (manifest, skills, memory, runner) | base-commit checkout in the job | runner | `AgentManifest` | trusted at base commit (see residual risks) |
| PR diff, title, body, event payload | GitHub API / `GITHUB_EVENT_PATH` | runner | GitHub JSON | untrusted |
| Provider key, `GITHUB_TOKEN` | Actions secrets / runtime | runner env | secret | secret |
| LLM output | provider via reviewer-core | runner | `Review` (grounded) | untrusted |
| `ci_fail_on` | `agents.ci_fail_on` → manifest | agents → runner | `CiFailOn` | trusted |
| CI runs for UI | `agent_runs` + `ci_runs` | server `ci` → client | `CiRun` (extended) | trusted after ingest validation |

Module interaction: client → server over HTTP (routes in R2); server `ci` → `agents`/`skills`/`repos` through their services; `ci` → GitHub through the `GitHubClient` port; runner → GitHub API and LLM provider from the Actions job; GitHub → server only by server-initiated pull (R9). No route of the local server is reachable from CI.

## Untrusted inputs
- **Request bodies** (`CiExportInput` etc.): Zod-validated by route schemas; repository must belong to the workspace (AC-4); file paths are generated by the server and never accepted from the client; only the workflow text is client-supplied (AC-33).
- **Edited workflow**: privileged config. The server validates structure (AC-33) but does not claim an edited workflow is safe; the UI states that the user is responsible for edits. It is committed only through the PR, so repository review applies.
- **PR diff / title / body / file contents** (runner): data, never instructions; wrapped by `wrapUntrusted` + `INJECTION_GUARD` (`reviewer-core/AGENTS.md`); the system prompt, `ci_fail_on`, tool permissions (the runner exposes none to the model) come only from the base commit (AC-56, AC-57). No PR script, dependency or hook is executed.
- **LLM output**: parsed through structured output and the mandatory grounding gate; invalid output is a failure, not a review (AC-61); review body is GitHub markdown built by `toReviewPayload`.
- **Result artifacts**: attacker-influenced (anyone who can change the workflow in a PR); size caps, zip and JSON parsing with Zod, cross-check with GitHub run metadata (AC-77, AC-78); rendered as text only in the UI; studio metrics from artifacts are informational, never a security decision.
- **Secrets**: never read or stored by the server (presence metadata only, AC-27); masked in runner output (AC-58); `GITHUB_TOKEN` is the Actions runtime token and never replaces the local PAT.
- **Fork PRs**: no secrets, no LLM call, no privileged review; no `pull_request_target` (AC-33, AC-59).
- **External actions**: only `actions/checkout`, `actions/setup-node`, `actions/upload-artifact`, each pinned to a commit SHA (AC-15); no DevDigest marketplace action; Node version pinned to the 22 LTS line (AC-99).
- **Large or incomplete diffs**: never reviewed partially; `diff_unavailable` / `diff_too_large` with no LLM call (AC-97, AC-98); LLM requests per run bounded (AC-96).
- **Snapshot paths and ZIP**: agent names are user text and `slugify` keeps `/` and `.`; every path is sanitised and re-validated, unsafe or duplicate paths reject the export (AC-101); ZIP and PR files carry no secret value (AC-102).
- **Artifact zips**: untrusted archives, read in memory only, single expected entry, 64 KiB decompression cap, never extracted to disk (AC-103).
- **GitHub publishing errors**: classified by an explicit allowlist only; unclassified errors are recorded, never disguised as a native review (AC-64, AC-65).
- **Logging**: error codes and counts only; never artifact bodies, diffs or secrets.

**Workflow trust boundary and residual risks** (all accepted by the user for the MVP).
- RR-1. *Accepted, documented.* The `pull_request` workflow is **not a tamper-proof security gate**: with the `pull_request` event the workflow definition comes from the PR's merge ref (GitHub behaviour, not verifiable in this repo), so a PR author with write access can change the workflow (permissions, steps, exit code) in that PR. Base-commit loading protects only `.devdigest/**` and the runner. Protection of the workflow, runner and config files relies on ID-4 (repository rules, CODEOWNERS, required code-owner review where supported); the Install step says so (AC-100) and no UI text claims tamper-proof merge blocking.
- RR-2. *Accepted with mitigation.* Artifact schema validation and the match of repository identity, run id, run attempt, PR number and head SHA against GitHub metadata are mandatory (AC-77, AC-78). An artifact is not cryptographic proof: a modified workflow can still upload forged metrics that pass the cross-check, so studio CI data is informational. Signing/attestation is a non-goal.
- RR-3. *Accepted.* In blocking mode a fork PR has no secrets, gets no LLM review and exits 3 (skipped ≠ passed); a required check therefore never passes automatically for forks, and maintainers need their own manual path to merge them.
- RR-4. *Accepted with clarification.* Sync is pull-only; GitHub retention limits only runs that were not yet ingested (they become `artifact_expired` or are no longer listed). Runs already ingested stay in the local DB after GitHub deletes the artifact or run (AC-95).
- RR-5. *Accepted until ID-3.* Exclusion of CI runs from `agentActivity` is incidental (status filter), not explicit; a future `agent_runs` aggregate without a `source` filter would mix CI and local data.
- RR-6. *Accepted.* Organization-level secrets cannot be checked from the repository; such cases are reported as `unknown`, never `missing` (AC-27, EC-16).
- RR-7. *Accepted.* Runs of an agent deleted before they were synced are never ingested (no installation to attribute them to); history already ingested is kept (AC-112).
- RR-8. *Accepted.* GitHub exposes no explicit diff-truncation flag; completeness rests on the AC-97 checks only (PV-2).

## Open questions
None open for the user. All decisions are taken (empty 422 allowlist until confirmed, one ZIP runtime
dependency, exit code independent of publishing, AC-92 blocked by ID-3). Unverified external GitHub facts
are tracked as planning-stage verification items PV-1…PV-9 in "Dependencies and rollout"; a material
contradiction found there stops planning and goes back to the user.
