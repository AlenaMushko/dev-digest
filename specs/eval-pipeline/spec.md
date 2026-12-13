# Spec: Eval Pipeline — curated gold set, mechanical scoring and run comparison for reviewer agents
Spec ID: eval-pipeline
Parent: none
Created: 2026-12-13
Status: draft
Supersedes: none

## Problem and user

**User:** an engineer who maintains a reviewer agent (system prompt, model, attached skills) and must know whether a change made the agent better or worse, without re-reading dozens of reviews by hand.

**Today (current state, cited):**
- **Tables exist but nothing uses them.**
  - `eval_cases` (`workspace_id`, `owner_kind` skill|agent, `owner_id`, `name`, `input_diff`, `input_files`, `input_meta`, `expected_output`, `notes`) and `eval_runs` (one row per single *case* execution: `case_id` FK, `actual_output`, `pass`, `recall`, `precision`, `citation_accuracy`, `duration_ms`, `cost_usd`) are defined in `server/src/db/schema/eval.ts:7-37`.
  - A grep of `server/src/modules`, `server/test` and `client/src` finds no reader or writer. `server/src/db/seed.ts:27` states eval data starts empty.
- **Contracts exist but are template shapes.** `EvalRun`, `EvalPerTrace`, `EvalCase`, `EvalOwnerKind` (`contracts/knowledge.ts:269-295`) and `EvalCaseInput`, `EvalRunRecord`, `EvalRunResult`, `EvalTrendPoint`, `EvalDashboard` (`contracts/eval-ci.ts:17-95`). Metric names there are `recall`, `precision`, `citation_accuracy`. They carry no dataset version, agent version, model or snapshot, and `input_files` / `expected_output` are `z.unknown()`.
- **Client has placeholders only.**
  - `client/messages/en/eval.json` holds strings for a dashboard, case editor and an `evalsTab` (labels `RECALL / PRECISION / CITATION ACCURACY`) that no component renders.
  - The agent editor tabs are `config`, `skills`, `context` (`client/src/app/agents/[id]/_components/AgentEditor/constants.ts:11-15`); the comment there says Evals "come in later milestones".
  - `app-shell/helpers.ts:42` already maps `/eval*` to nav key `eval`, but there is no sidebar entry or route.
  - `FindingCard` offers accept / dismiss only (`FindingCard.tsx`, `actOnFinding` in `modules/reviews/findings.ts:11-37`); its comment names "eval cases from accept/dismiss" as the intended next use of those decisions.
- **Reusable building blocks (to be reused, not rebuilt).**
  - Engine: `reviewPullRequest(ReviewInput)` takes a parsed `UnifiedDiff`, `systemPrompt`, `model`, `skills`, `strategy`, an injected `llm`, and returns `ReviewOutcome { review, grounding, dropped[], tokensIn, tokensOut, costUsd }` (`reviewer-core/src/review/run.ts:45-106,108-126`). It needs no PR and no DB.
  - Grounding: `groundFindings` / `groundingSummary` keep a finding only when its range intersects a hunk of the same file (`reviewer-core/src/grounding.ts`); dropped findings come back with reasons.
  - Agent versioning: any config change, including a skill relink, bumps `agents.version` and snapshots provider, model, system prompt, output schema, strategy, `ci_fail_on`, `repo_intel` and skill ids into `agent_versions` (`modules/agents/repository.ts:164-226,262-310`).
  - Skills: `loadPromptSkills(agentId)` (`modules/reviews/repository.ts:55`) used by the review executor (`run-executor.ts:218`).
  - Cost: the engine returns `costUsd` (OpenRouter real usage, otherwise a price-table estimate); `agent_runs.cost_usd` (`db/schema/runs.ts`).
  - Finding source: `findings` (`file`, `start_line`, `end_line`, `severity`, `category`, `title`, `accepted_at`, `dismissed_at`; `db/schema/reviews.ts:30-50`), `reviews.agent_id`, `reviews.head_sha`, `pr_files.patch`, `pull_requests.files_head_sha` (`db/schema/pulls.ts`).
  - Async lifecycle precedent: claim, state transitions and boot reaper (`modules/onboarding/repository.ts`, `server/src/app.ts:89-94`).
  - Ownership: `getContext` supplies `workspaceId` (`modules/_shared/context.ts:14-23`).

**Why now:** lab 6 homework. Prompt, model or skill changes are made blind today; the product already stores every accept / dismiss decision, which is the raw material for a gold set.

**Packages affected:**
- `server`: new `eval` module (routes → service → repository + pure scoring domain), a migration that reshapes `eval_cases` / `eval_runs` and adds `eval_run_results`, seed of curated cases, a boot reaper, a sensitivity script, `verify:l06`.
- `client`: `FindingCard` action, case modal, Evals tab in the agent editor, Eval Dashboard route and sidebar entry, compare modal, hooks, strings.
- Both `vendor/shared` copies: contract changes (byte-identical).
- `reviewer-core`: no logic change (consumed as is).
- `mcp`: typecheck only.

**Designs (user-supplied mock, references only, not data):**
- `design: 7.png` — case modal "Eval case · stripe-key-leak": Name, Input tabs **Diff / Files / PR meta**, Expected output JSON editor with "valid JSON" badge and "Finding skeleton" button, result strip "Last run passed · expected 1 finding, got 1 · 1.8s · $0.02", "Run on save" toggle, Cancel / Run case / Save.
- `design: 8.png` — Agent editor, **Evals** tab: Eval metrics cards (Recall, Precision, Citation accuracy, Traces passed 17/20) with deltas, "View full dashboard →", case list (name, "expected N finding(s), got M", severity · category chip or `empty []`, run / edit / delete), "3 / 5 passing", "Run all evals", "New eval case", states passing / failing / never run.
- `design: 9.png` — "Compare runs · v6 → v7": metric deltas (Recall, Precision, Citation, Cost), system prompt diff, "Promote v7".
- `design: 10.png` — Eval Dashboard for one agent: warning banner "Precision dipped 2pts on v7", three metric cards with sparklines, Metric trend chart, Recent runs table (select two, Compare) with Ran at / Version / Recall / Precision / Citation / Pass / Cost, agent picker, 30 days range, "Run eval".
- `design: 11.png` — Eval Dashboard, all agents: one row per agent (last run version, date, pass count, Recall / Prec / Cite, sparkline), "Run all agents", Recent eval runs across agents.
- `design: 12.png` — FindingCard inside a review run, with the red-framed **Turn into eval case** action next to Accept / Dismiss / Learn / Reply to author.

**Design ↔ decision alignment:**
1. Metric names. The task text calls the third metric **Grounding pass rate**; the mock labels it "Citation accuracy". This spec uses **Grounding pass rate** in the API and UI, and replaces the template field `citation_accuracy` (unused so far).
2. Case modal shows a **Files** tab; the existing `input_files` column and contract field are kept and edited there (AC-12). The engine has no files input (`ReviewInput`, `reviewer-core/src/review/run.ts:45-106`), so files are stored and displayed only and the tab says so explicitly.
3. Out of scope even though drawn (user decision): **Run all agents** (design 11), **Promote vN** (design 9), **Run on save** (design 7). Rendered in none of the new UI.
4. "Eval metrics" cards on the Evals tab show deltas only against the immediately preceding **comparable** run (AC-50); the same rule feeds the dashboard banner (AC-32). Manual compare of any two runs stays available with warnings (AC-33).
5. Status strip in the case modal ("Last run passed · expected 1 finding, got 1") is the result of the latest run of that case, never a side effect of Save (AC-13).

## Goals / Non-goals

**Goals**
- G1. A persisted gold set per agent that lives in Postgres next to real findings and can be created from an accepted or dismissed finding after review in a modal.
- G2. A run that freezes the cases and the agent configuration it used, so later edits never change its result.
- G3. Mechanical, deterministic, LLM-free scoring of **Recall**, **Precision** and **Grounding pass rate**, plus the count of invalid citations.
- G4. History and two-run comparison showing model, prompt version, dataset version, cost and per-metric deltas.
- G5. Metrics that respond predictably to prompt changes, shown by a sensitivity test (baseline → changed → deliberately bad).
- G6. `cd server && pnpm verify:l06` is green with no model call.

**Non-goals**
- No LLM judge. Explanation quality, if ever added, is a separate metric and never part of mechanical recall.
- **Run all agents**, **Promote vN**, **Run on save**: out of scope (user decision).
- Skill-owned eval cases: `owner_kind='skill'` stays in the schema but no skill UI or API is added.
- No cancel button, no scheduled or CI-triggered eval runs, no cross-workspace sharing, no export / import of datasets.
- No new design-system components beyond what the screens need; no change to the review pipeline.
- No score for severity, category or title agreement (see Scoring limits).

## User stories

- US-1. As a reviewer, I want to turn an accepted or dismissed finding into an eval case after previewing and editing it, so that real decisions become regression tests.
- US-2. As an agent maintainer, I want to create, edit and delete eval cases by hand, including diff, files, PR meta and expected findings, so that I can curate a gold set.
- US-3. As an agent maintainer, I want to run all cases of an agent against its current configuration, so that I see Recall, Precision and Grounding pass rate.
- US-4. As an agent maintainer, I want every run to record model, prompt version, dataset version, cost and a frozen copy of the cases, so that results stay reproducible.
- US-5. As an agent maintainer, I want to compare two runs side by side, so that I can tell whether a prompt, model or skill change helped.
- US-6. As a team member, I want a sidebar Eval Dashboard with the latest runs and statuses per agent, so that regressions are visible at a glance.
- US-7. As a course student, I want a sensitivity test and a `verify:l06` command, so that I can prove the harness reacts to prompt quality without spending tokens on CI.

## Acceptance criteria (EARS)

Terms. **Case** = `eval_cases` row owned by one agent. **Expectation** = one item of `expected_output`. **Finding** in scoring = a finding in `ReviewOutcome.review.findings` (already grounded). **Match** = same file and overlapping inclusive line ranges (AC-23). **Comparable runs** = see AC-50.

### A — Data model and contracts

- **AC-1** (US-2, US-4). The server shall store eval data in three tables: `eval_cases` (reshaped), `eval_runs` (one row per run of an agent) and `eval_run_results` (one row per case in a run), created by one forward-only Drizzle migration that, after the guard of AC-49, removes the unused per-case shape of `eval_runs` (`db/schema/eval.ts:22-37`) and adds a partial unique index on `eval_runs(agent_id)` covering rows whose status is `queued` or `running` (AC-19).
- **AC-2** (US-2). The `eval_cases` row shall keep `workspace_id`, `owner_kind`, `owner_id`, `name`, `input_diff`, `input_files`, `input_meta`, `expected_output`, `notes`, and add `source_finding_id` (nullable, set to NULL when the finding is deleted), `created_at` and `updated_at`.
- **AC-3** (US-2). The API shall reject an eval case with `owner_kind='agent'` whose `owner_id` is not an agent of the caller's workspace with 404, and a second case with the same `name` for the same owner with 409.
- **AC-4** (US-2). `expected_output` shall be a JSON array of expectations `{ expect, file, start_line, end_line?, severity?, category?, title? }` where `expect` is `must_find` or `must_not_flag` (default `must_find` when absent), `file` is non-empty, `start_line ≥ 1`, `end_line` defaults to `start_line` and must be ≥ `start_line`. An empty array is valid and means "a clean diff: the agent shall report nothing".
- **AC-5** (US-2). The API shall reject an expectation whose `file` is not present in `input_diff`, or whose line range does not intersect any hunk of that file (the same new-side rule as `groundFindings`), with 422 and the index of the offending expectation.
- **AC-6** (US-2). `input_diff` shall be a unified diff that may contain several files; no contract or column shall restrict a case to one file. Maximum sizes: `input_diff` 200 KB, `input_files` 400 KB, `expected_output` 100 items, `name` 120 chars, 100 cases per agent; larger input is rejected with 413 / 422.
- **AC-7** (US-4). The eval contracts shall be changed additively-or-by-rename in both `vendor/shared` copies, byte-identical, with `grounding_pass_rate` replacing `citation_accuracy`, and shall add: case `expected_output` typed as the expectation array, `input_files` typed as `Array<{path, content}> | null`, run record fields (AC-21), per-case result, compare response and list/dashboard responses. `scripts/check-contracts.sh` shall pass.
- **AC-47** (US-2). IF a case holds a `must_find` and a `must_not_flag` expectation whose files are equal (after the AC-23 path normalisation) and whose inclusive line ranges overlap, THEN the API shall reject the case with 422 `contradictory_expectations` and the indices of both expectations. Two expectations of the same kind may overlap.
- **AC-48** (US-1, US-2). The server shall run the existing shared-kernel `redactText` (`server/src/modules/_shared/redact.ts`; no second pattern set) over `input_diff`, every `input_files[].content` and the text of `input_meta` (a) before a case is persisted (API create / update, finding-made drafts, seed) and (b) again on the frozen snapshot before it is sent to the model. Redaction shall replace matched text in place and shall neither add nor remove a line break, so line numbers stay valid; AC-5 validation runs on the redacted diff. Draft and save responses carry `redactions` (counts per class) and the modal shall show a notice WHEN the total is above 0. Fixtures and seeded cases shall use synthetic secrets that no `REDACTION_PATTERNS` class and no entropy rule matches.
- **AC-49** (US-4). The migration of AC-1 shall begin with a guard that aborts with an explicit error and changes nothing IF `eval_cases` or `eval_runs` contains any row; the guard shall precede every `DROP` and `ALTER` in the migration SQL.

### B — Turn a finding into a case

- **AC-8** (US-1). WHEN the user views a finding that is accepted or dismissed and whose review has an `agent_id`, the FindingCard shall show a **Turn into eval case** action beside Accept / Dismiss / Learn / Reply (design 12). WHILE the finding is neither accepted nor dismissed, or its review has no agent, the action shall be disabled with a hint (`evals.turnIntoCase.hint*`).
- **AC-9** (US-1). WHEN the action is activated, the server shall build an **unsaved draft** (`GET /findings/:id/eval-case-draft`) and the client shall open the case modal prefilled from it; nothing is persisted and no LLM call is made.
- **AC-10** (US-1). The draft shall be built as follows. `name` is a slug of the finding title (suffix `-2`, `-3` on collision). `input_diff` is by default the `pr_files.patch` of the **finding's file only**, with its original line numbers and its header lines untouched. `input_meta` carries the PR title and body. `expected_output` has one expectation from the finding (`file`, `start_line`, `end_line`, `severity`, `category`, `title`) with `expect='must_find'` for an accepted finding and `expect='must_not_flag'` for a dismissed one. The user may edit every field before saving.
- **AC-11** (US-1). WHEN the finding was dismissed, the modal shall mark the draft as "must not flag — confirm" and the case shall be created only when the user presses Save. WHEN an accepted finding's draft is saved the same Save path is used (one persistence path for hand-made and finding-made cases).
- **AC-12** (US-2). The case modal shall provide three input tabs: **Diff**, **Files**, **PR meta**. The **Files** tab shall edit `input_files` as a list of `{path, content}` entries (add, edit, remove) and show an empty state when the value is null. The tab shall carry the persistent label "Stored and shown only — not passed to the model" (`evals.files.notSent`); the files take no part in a run.
- **AC-13** (US-2). WHEN the user presses Save, the server shall persist the case and shall not start any run or LLM call. The modal's "Run case" button is a separate action (AC-16).
- **AC-14** (US-1). IF a case already exists for the same `source_finding_id` and agent, THEN the draft endpoint shall return `existing_case_id` and the modal shall offer opening that case instead of creating a duplicate.
- **AC-15** (US-1). IF the finding's review `head_sha` differs from the PR's `files_head_sha`, THEN the draft shall carry `stale_diff = true`, the modal shall warn that the patch may not match the finding's line numbers, and Save shall stay disabled until the user has corrected the diff or the expectation lines where needed and ticked an explicit confirmation (`evals.stale.confirm`). The create request of a finding-made case shall carry `confirm_stale = true`; the server recomputes staleness from `source_finding_id` and otherwise returns 409 `stale_diff_unconfirmed`. AC-5 validation applies in every case.

### C — Runs

- **AC-16** (US-3). WHEN the user starts a run (`POST /agents/:id/eval-runs`, body optional `{ case_id }`), the server shall respond 202 with `{ run_id, status: 'queued' }`. Without `case_id` the run covers all cases of the agent (`scope='all'`); with `case_id` it covers that one case (`scope='case'`).
- **AC-17** (US-4). In the same transaction that creates the run, the server shall freeze: the full content of every included case (`cases_snapshot`, already redacted per AC-48); the effective configuration `agent_config` — provider, model, system prompt, output schema, strategy and the ordered skill prompt blocks with their full content as `loadPromptSkills` returns them (`ci_fail_on` and `repo_intel` are stored but unused by eval runs and excluded from the hash); `agent_version`; `dataset_hash` (SHA-256 of the canonical JSON of the included cases' `name`, `input_diff`, `input_files`, `input_meta`, `expected_output`, sorted by case id); and `config_hash` (SHA-256 of the canonical JSON of the effective configuration, skill content included, so a skill text edit changes it even when `agent_version` does not). The API shall display the first 8 hex characters as `dataset_version` and `config_version`; every equality check uses the full hashes. Execution shall read only this snapshot, so editing or deleting a case, the agent or a skill after the run started does not change that run.
- **AC-18** (US-3). The run shall execute each snapshotted case with `reviewPullRequest` using the frozen config and the parsed `input_diff`, with no repo-intel, memory or project-context input (so a result depends only on case + config + model), at most 3 cases in parallel, one result row per case in `eval_run_results` containing the findings returned, `dropped` findings with reasons, per-case counts, pass flag, duration, tokens and cost.
- **AC-19** (US-3). IF there are no cases for the agent, THEN `POST /agents/:id/eval-runs` shall return 422 `no_eval_cases` and create no run. The database shall enforce at most one `queued` or `running` run per agent through the partial unique index of AC-1; IF an insert violates it, including under concurrent requests, THEN the server shall return 409 with the active run's id and create no second run. The service shall not rely on a read-then-insert check.
- **AC-20** (US-3). IF a case fails with an LLM or timeout error after the adapter's own retries, THEN its result shall be `status='error'` with the message, shall be excluded from all metric denominators, and the run shall still finish as `succeeded` with `errored_cases > 0`. IF every case errors, THEN the run shall finish as `failed`.
- **AC-21** (US-4). Each `eval_runs` row shall record: `agent_id`, `workspace_id`, `scope`, `status` (`queued|running|succeeded|failed`), `provider`, `model`, `agent_version`, `dataset_hash`, `config_hash` (both full), `agent_config` (JSON snapshot), `cases_snapshot`, `cases_total`, `cases_passed`, `errored_cases`, `recall`, `precision`, `grounding_pass_rate` (each nullable), `invalid_citations`, `tp`, `fp`, `fn`, `cost_usd`, `tokens_in`, `tokens_out`, `duration_ms`, `error`, `created_at`, `started_at`, `finished_at`. The API exposes `dataset_version` and `config_version` (8-character prefixes) instead of the full hashes.
- **AC-22** (US-3). WHEN the server boots, it shall mark every run left `queued` or `running` as `failed` with `error='interrupted'` (precedent: `server/src/app.ts:89-94`).

### D — Scoring (pure code, no LLM)

Matching and metrics are one pure function in the server `eval` domain; it imports no LLM, network or DB module.

- **AC-23** (US-3). A finding and an expectation **match** IF their `file` values are equal after trimming a leading `a/`, `b/` or `./` AND their inclusive ranges `[start_line, end_line]` share at least one line.
- **AC-24** (US-3). For each case the scorer shall pair `must_find` expectations with findings one-to-one so that the number of pairs is the maximum possible (maximum-cardinality bipartite matching over the AC-23 edges), deterministically: expectations are processed in array order, the candidate findings of each are tried in order of larger overlap length, then smaller `start_line`, then smaller `end_line`, then earlier position in the engine's output, and an augmenting-path search finds the matching. Among equally large matchings the result follows this procedure, never map or hash order. An expectation without a pair is a **false negative (FN)**; a pair is a **true positive (TP)**.
- **AC-25** (US-3). Every finding not paired is exactly one **false positive (FP)**: a finding is counted once in total, in exactly one of TP or FP, never twice. A finding that also matches a `must_not_flag` expectation is still one FP and is additionally labelled `forbidden_hit` in its result; `must_not_flag` expectations are never paired and never counted as FN.
- **AC-26** (US-3). Run-level metrics shall be micro-averaged over non-errored cases: `recall = TP / (TP + FN)`, `precision = TP / (TP + FP)` (strict: every unpaired finding is an FP). A ratio whose denominator is 0 is `null`, shown as "—", never 0 or 1.
- **AC-27** (US-3). `grounding_pass_rate = kept / (kept + dropped)` summed over non-errored cases, where `kept` is `review.findings.length` and `dropped` is `dropped.length` from the engine; `null` when both are 0. `invalid_citations` is the total `dropped`.
- **AC-28** (US-3). A case shall pass IF it has no FN, no FP and `invalid_citations = 0` (no finding of that case was dropped by grounding); its stored counts are `tp`, `fp`, `fn`, `invalid_citations`, `expected` (number of `must_find`) and `got` (number of findings). `cases_passed` is the number of passing non-errored cases.
- **AC-29** (US-3). The scorer shall make no network or LLM call and shall return identical output for identical input and finding order.
- **AC-30** (US-3). The spec's scoring limits (Non-functional requirements, "Scoring limits") shall be shown to users as a short help text in the Evals tab (`evals.scoring.limits`).

### E — History, comparison, dashboard

- **AC-31** (US-5, US-6). The server shall expose: `GET /agents/:id/eval-runs` (newest first, `scope='all'` only, `limit` ≤ 50, default 20, optional `days`), `GET /eval-runs/:id` (run, config snapshot, per-case results), `GET /eval-runs/compare?a=&b=`, and `GET /eval/dashboard` (per-agent summary for all agents of the workspace, and, with `?agent_id=`, the single-agent dashboard: current metrics, deltas per AC-50 (`null` unless comparable), trend points of succeeded `scope='all'` runs, recent runs, `alert`). All routes are workspace-scoped; a foreign or unknown id returns 404.
- **AC-32** (US-6). The single-agent dashboard `alert` shall be set WHEN the latest run and the immediately preceding run are comparable (AC-50) AND any of recall, precision or grounding pass rate dropped by 0.02 or more; the text names the metric(s) and the run versions and states no cause. IF they are not comparable, THEN no delta and no alert shall be computed and the dashboard shall show an informational note with the reason (`dataset_changed`, `errors` or `no_previous`).
- **AC-33** (US-5). `compare` shall accept any two runs of the same agent (422 `different_agents` otherwise, 404 for unknown ids) and return for runs A and B: the three metrics, `invalid_citations`, `cost_usd`, `cases_passed/cases_total`, model, provider, `agent_version`, `config_version`, `dataset_version`, both system prompts, both skill id lists, a `config_changed` flag from the full `config_hash`, the signed deltas, per-case status (`pass|fail|error|absent`) for every case id present in either snapshot, and `warnings[]` with any of `dataset_mismatch`, `scope_mismatch`, `errors_in_a`, `errors_in_b`. Deltas are returned even when warnings exist.
- **AC-34** (US-5). WHEN two rows are selected in "Recent runs", the client shall enable **Compare** and open the compare modal showing the metric deltas (Recall, Precision, Grounding pass rate, Cost), model, agent version, config version, dataset version, a line diff of the two system prompts, and one visible warning for every entry of `warnings[]`. It shall show no Promote action.
- **AC-35** (US-5). The Recent runs table shall show for each run: ran at, agent version, config version, dataset version, model, Recall, Precision, Grounding pass rate, pass `n/m`, cost, and a warning mark WHEN `errored_cases > 0`.
- **AC-50** (US-5, US-6). Two runs are **comparable** IF both have `scope='all'`, `status='succeeded'`, `errored_cases = 0` and an identical full `dataset_hash`. Automatic deltas (Evals-tab cards, dashboard cards, all-agents rows) and the regression alert (AC-32) shall use only the immediately preceding succeeded `scope='all'` run of the same agent and only WHEN it is comparable with the latest run; otherwise the delta is `null`, shown as "—" with its reason. Manual comparison (AC-33) is never blocked by this rule.
- **AC-51** (US-6). The dashboard, all-agents summary, run-history list and Evals-tab list queries shall select only scalar summary columns of `eval_runs`, shall not join `eval_run_results`, and their response schemas shall not contain `cases_snapshot`, `agent_config` or per-case results or findings; full data is served only by `GET /eval-runs/:id` and `compare`.

### F — UI

- **AC-36** (US-3). The agent editor shall have an **Evals** tab (`?tab=evals`) with: metric cards (Recall, Precision, Grounding pass rate, Traces passed `n/m`) with deltas per AC-50 ("—" when not comparable), the case list (name; `expected N finding(s), got M` from the latest run that included the case, or "never run"; a chip of the first expectation's `severity · category` or `empty []`; run, edit, delete), a `passing / total` badge, **Run all evals (N)** where N is the number of cases, visible before the run starts, **New eval case**, a link "View full dashboard →" to the agent dashboard, and the run history with compare selection (AC-34, AC-35).
- **AC-37** (US-6). The sidebar shall list **Eval Dashboard** in the Skills Lab group, linking to a page with one row per agent (last run version, date, pass count, Recall, Precision, Grounding pass rate, sparkline) and a "Recent eval runs, all agents" table; a row opens the single-agent dashboard (design 10). The page shall have no "Run all agents" action; the single-agent page has **Run eval (N)** with the case count shown before the run starts.
- **AC-38** (US-3). WHILE a run is `queued` or `running`, the client shall poll its status every 2 s, show progress `done/total` cases, disable the run buttons for that agent, and stop polling on a terminal status or when the page unmounts.
- **AC-39** (US-2). WHEN the user presses **Finding skeleton** in the modal, the client shall insert a `must_find` expectation template at the end of the JSON. The JSON editor shall show a `valid JSON` / `invalid JSON` badge and disable Save while the JSON or any expectation is invalid (AC-4).
- **AC-40** (US-2). WHEN the user presses **Run case** in the case modal for a saved case, the client shall start a `scope='case'` run (AC-16) and show its result in the modal strip ("Last run passed/failed · expected N, got M · duration · cost"); for an unsaved case the button shall be disabled.
- **AC-41** (US-3). All new strings shall live in `client/messages/en/*.json` (the existing `eval.json` namespace is extended; unused keys of the template are removed), and every new component shall have loading, empty, error and populated states.
- **AC-42** (US-2). WHEN a case is deleted, the client shall ask for confirmation; the server shall delete the case without affecting stored runs (results keep their frozen snapshot).

### G — Curated set, sensitivity test, verify command

- **AC-43** (US-7). The repository shall ship at least **8** curated cases for the built-in **Security Reviewer** agent, seeded idempotently (`server/src/db/seed.ts` pattern, skipped when a case of the same name exists), covering at least: a hard-coded secret, an SSRF / untrusted-input sink, a missing-header bug, a clean diff (`[]`), a `must_not_flag` case, and one multi-file diff. Every seeded case shall pass AC-5 and AC-47 validation, shall be left unchanged by `redactText` (AC-48), and shall use obviously synthetic secrets.
- **AC-44** (US-7). A script `pnpm eval:sensitivity` (server) shall run, against the curated set and a real model, through the normal run path and with model, provider, strategy and skills unchanged so that only the system prompt differs: baseline, then a changed prompt, then a deliberately bad prompt. IF the outcome is inconclusive (the bad prompt is not lower than baseline on any of the three metrics, or the changed prompt leaves all three identical), THEN the script shall run the baseline once more and report the baseline run-to-run difference. The script shall restore the agent's original system prompt in a `finally` block and write a markdown report with the three metrics, `invalid_citations`, cost, model and the config / dataset versions per variant. The script is manual, never part of CI or `verify:l06`.
- **AC-45** (US-7). The recorded report (`specs/eval-pipeline/sensitivity-report.md`) shall show that the deliberately bad prompt scores lower than baseline on at least one metric (by more than the baseline run-to-run difference when a second baseline was needed) and that the changed prompt moves at least one metric.
- **AC-46** (US-7). `server/package.json` shall define `verify:l06` as a Vitest run of the eval suites plus the contract check. No test in it shall call a model. The mandatory suites (case validation and redaction, scoring, snapshot execution with fake dependencies, draft builder, dashboard / compare builders, migration-guard static check) shall run without Docker and without a provider key; only the integration suite is skipped when Docker is unavailable.

## Edge cases

| ID | Situation | Expected behaviour | AC |
|---|---|---|---|
| EC-1 | Agent produces zero findings on a `must_find` case | FN > 0, precision for that case contributes 0 FP; case fails | AC-24, AC-28 |
| EC-2 | Agent produces zero findings on every case | `precision = null` ("—"), recall low, dashboard shows "—" without crashing | AC-26 |
| EC-3 | Dataset has no `must_find` items (only clean cases) | `recall = null`; precision still scored | AC-26 |
| EC-4 | Two findings overlap one expectation | One TP, the other exactly one FP (no double count) | AC-24, AC-25 |
| EC-5 | One finding spans lines of two expectations | Pairs with the first expectation in array order; the second becomes FN unless another finding matches | AC-24 |
| EC-6 | Finding hits a `must_not_flag` range | One FP, labelled `forbidden_hit` | AC-25 |
| EC-7 | Finding's file path differs only by `a/` / `b/` / `./` prefix | Treated as equal | AC-23 |
| EC-8 | Case edited or deleted while a run is in flight | The run is unaffected (frozen snapshot) | AC-17 |
| EC-9 | Agent prompt edited while a run is in flight | The run is unaffected; the next run records the new `agent_version` | AC-17 |
| EC-10 | Server restarts mid-run | Run becomes `failed: interrupted` on boot; no partial metrics shown as final | AC-22 |
| EC-11 | LLM key missing or provider outage | Case results `error`; if all fail the run is `failed`; UI shows the error | AC-20 |
| EC-12 | Second "Run all evals" click, another tab or two concurrent POSTs | The partial unique index lets one insert win; the other gets 409 with the active run id and the UI attaches to it | AC-19, AC-38 |
| EC-13 | Manual compare of runs with different datasets, scopes or errors | Allowed; `warnings[]` shown; per-case status `absent` where missing; automatic deltas stay hidden | AC-33, AC-34, AC-50 |
| EC-14 | Finding's agent was deleted | Action disabled | AC-8 |
| EC-15 | Finding comes from a hook detector (`kind` ≠ `finding`, no agent) | Action disabled | AC-8 |
| EC-16 | PR advanced after the review | `stale_diff` warning; Save blocked until correction and explicit confirmation; server 409 without `confirm_stale` | AC-15 |
| EC-17 | `pr_files.patch` is null (binary / too large) | Draft endpoint returns 422 `no_patch`; user can create the case manually | AC-9 |
| EC-18 | Same finding turned into a case twice | `existing_case_id` returned | AC-14 |
| EC-19 | Expected JSON invalid or expectation outside diff | Save disabled in UI; API 422 with index | AC-5, AC-39 |
| EC-20 | Skill content edited without relinking | `agent_version` stays; `config_hash` / `config_version` changes, so compare shows `config_changed` | AC-17, AC-33 |
| EC-21 | Run with 100 cases | Runs at concurrency 3; progress visible; cost shown on completion | AC-18, AC-38 |
| EC-22 | `must_find` and `must_not_flag` overlap in one case | 422 `contradictory_expectations` with both indices | AC-47 |
| EC-23 | Diff, file or PR text contains a secret | Masked in place before saving and before the model call; line numbers unchanged; notice shown | AC-48 |
| EC-24 | Latest run is not comparable with the previous one (dataset changed or errors) | Deltas "—", no alert, informational reason | AC-32, AC-50 |
| EC-25 | Migration runs while an eval table holds rows | Migration aborts with an explicit error and changes nothing | AC-49 |

## Non-functional requirements

- **Determinism.** The scorer is a pure function; same inputs → same outputs (AC-29). Verified by repeated-call unit tests.
- **No LLM in mechanical scoring or in saving a case.** Case create / update / delete and draft building make zero provider calls (AC-9, AC-13).
- **Reproducibility.** A finished run is self-contained: config, cases and dataset version are stored on the run; reading it never joins live `agent_versions` or `eval_cases` for content (AC-17).
- **Cost.** A run's `cost_usd` is the sum of per-case engine `costUsd`; `null` when no case reported a cost. No cost estimate and no budget cap in this spec; the UI shows the number of cases before a run starts (AC-36, AC-37).
- **Performance.** Dashboard, summary, history and Evals-tab list queries are lightweight by construction (AC-51): scalar columns only, no snapshots, findings or per-case join. No numeric latency target is set.
- **Limits.** 100 cases per agent, size limits per AC-6, run history page ≤ 50.
- **Isolation.** All reads and writes are scoped by `workspace_id` (AC-3, AC-31).
- **i18n / a11y.** Strings in `messages/en`; the modal is keyboard-operable with a focus trap; pass / fail is never conveyed by color alone (icon + text).
- **Contracts.** Both `vendor/shared` copies byte-identical (`scripts/check-contracts.sh`).
- **Observability.** The run logs one line per case (id, pass, tp/fp/fn, cost) and never logs diffs, file contents or secrets.

**Scoring limits (documented, user-visible per AC-30).**
1. **Incomplete labelling inflates FP.** Strict precision treats every finding without a paired `must_find` as false. A real issue the curator did not label counts against the agent. A case that holds a whole file's patch should list **all** known real issues in that file, otherwise precision is understated.
2. **Dismissed finding ≠ clean file.** A `must_not_flag` expectation only labels one location; other unlabelled findings in the same diff are still FPs (AC-25).
3. **Location-only match.** Severity, category, title and rationale are not compared. A wrong-issue finding on the same lines is a TP; a correct issue reported on different lines is a miss.
4. **Wide ranges over-match.** A finding spanning many lines can overlap an unrelated expectation; no span cap is applied.
5. **Pairing ties.** Pairing is a maximum one-to-one matching, so TP, FN and FP totals do not depend on the order of equally good pairings; which finding is shown against which expectation follows the fixed tie-break of AC-24 and is a convention.
6. **New-side lines only.** Ranges refer to new-file line numbers inside diff hunks (same as grounding); deleted-line findings cannot be expressed.
7. **Small, non-statistical sets.** With a few dozen cases, one case moves a metric by several points; the harness reports no confidence interval, so run-to-run LLM noise is measured only by the sensitivity script (AC-44).
8. **Context differs from production.** Runs exclude repo-intel, memory and project context (AC-18); an agent that depends on them is under-evaluated.
9. **Files tab is stored and shown only.** `input_files` is labelled "not passed to the model" and has no effect on results (AC-12).
10. **Redaction changes what the agent sees.** Secrets masked by AC-48 become `[REDACTED]`, so the agent cannot reproduce a finding on the masked value; a secret-detection case needs a synthetic fixture that redaction leaves intact (AC-43).
11. **Strict failure on grounding drops.** A case fails when any of its findings is dropped by grounding (AC-28), even when every expectation was matched.

## Dependencies and rollout

Order: 1) contracts in both `vendor/shared` copies + `check-contracts.sh`; 2) migration (reshape `eval_cases`, replace `eval_runs`, add `eval_run_results`) and a pure scoring module with its unit tests; 3) server module routes (cases, draft, runs, compare, dashboard) and boot reaper; 4) seed + `verify:l06`; 5) client hooks, then FindingCard action and case modal, Evals tab, Eval Dashboard and sidebar; 6) sensitivity script and recorded report.

- **Migration.** The guard of AC-49 aborts the migration if `eval_cases` or `eval_runs` holds any row (the operator exports or deletes them by hand); otherwise the unused per-case `eval_runs` shape is dropped, not migrated. Forward-only; rollback = revert the commit and the migration before any run is stored.
- **Backward compatibility.** No existing route or contract consumer changes: `EvalRun`, `EvalRunRecord`, `EvalDashboard` have no readers today (checked by grep). `mcp/` gets typecheck only.
- **Env.** The sensitivity script needs a configured provider key (existing settings); `verify:l06` and CI need none.
- **Location note.** The homework checklist names `specs/eval-pipeline.md`; the repo layout rule is `specs/<slug>/spec.md` (`specs/README.md` rule 1), so the file is `specs/eval-pipeline/spec.md`.

## Verification

Tests are grouped by suite; every AC appears in exactly one row. Rows marked **mandatory** run in `pnpm verify:l06` without Docker or a provider key; "fakes" means in-memory repository, fake LLM provider and fake clock behind the module's ports.

| AC | Level | Where (suite) | Fixture / precondition |
|---|---|---|---|
| AC-4, AC-5, AC-6, AC-47 | unit (mandatory) | server `eval-case-validation.test.ts` | expectation arrays, two-file diff, oversize payloads, overlapping `must_find` / `must_not_flag` |
| AC-48 | unit (mandatory) | server `eval-redaction.test.ts` + client notice in the case-modal suite | synthetic secrets of each `REDACTION_PATTERNS` class; assert in-place masking, equal line count, idempotence |
| AC-7 | unit (mandatory) | `scripts/check-contracts.sh` + server `eval-contract.test.ts` | both `vendor/shared` copies |
| AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29 | unit (mandatory) | server `eval-scoring.test.ts` | table tests: overlap, path prefixes, maximum matching vs greedy counter-example, shuffled input, duplicates, `forbidden_hit`, null denominators, invalid citations, import check that the module has no LLM / network / DB dependency |
| AC-16, AC-17, AC-18, AC-20, AC-21, AC-22 | unit with fakes (mandatory, Docker-independent) | server `eval-run-executor.test.ts` | edit / delete a case, the agent and a skill after start and assert the run is unchanged; concurrency ≤ 3 by counter; per-case and all-case LLM errors; recorded fields incl. both hashes; boot reaper on a seeded `running` row |
| AC-19 | unit with fakes (mandatory) + integration | server `eval-run-executor.test.ts` (no cases → 422, unique violation → 409) + `eval-db.it.test.ts` (two concurrent POSTs → one run) | fake repository raising a unique violation; testcontainers Postgres |
| AC-9, AC-10, AC-13, AC-14 | unit with fakes (mandatory) | server `eval-draft.test.ts` | finding + `pr_files.patch` fake; LLM spy asserts zero calls on draft and save; second draft returns `existing_case_id` |
| AC-15 | unit (mandatory) | server `eval-draft.test.ts` (stale flag, 409 without `confirm_stale`) + client case-modal suite (Save gated by confirmation) | `head_sha` ≠ `files_head_sha` |
| AC-32, AC-33, AC-50 | unit (mandatory) | server `eval-dashboard-builders.test.ts` | drop of 0.019 vs 0.02; differing dataset, scope, errors; different agents; `config_changed` |
| AC-1, AC-2, AC-3, AC-42, AC-49 | integration | server `eval-db.it.test.ts` (skipped without Docker) + `eval-migration-guard.test.ts` (static check that the guard precedes every `DROP` / `ALTER`, mandatory) | testcontainers Postgres; a row present in `eval_runs` aborts the migration |
| AC-31, AC-51 | integration | server `eval-routes.it.test.ts` (skipped without Docker) | list, detail, compare, dashboard, foreign-workspace 404; payload keys exclude snapshots, config and results |
| AC-43 | unit (mandatory) + integration | server `eval-seed.test.ts` (≥ 8 cases, valid per AC-5 / AC-47, unchanged by `redactText`) + idempotent double seed in `eval-db.it.test.ts` | fixtures module |
| AC-8 | unit | client `FindingCard.test.tsx` | accepted / dismissed / open / no-agent finding |
| AC-11, AC-12, AC-39, AC-40 | unit | client case-modal suite | dismissed draft confirm, Files tab states and label, skeleton and JSON validity, saved vs unsaved Run case |
| AC-30, AC-36, AC-38, AC-41 | unit | client Evals-tab suite + polling hook test | limits text, cards, case list states, fake timers, i18n keys, loading / empty / error / populated |
| AC-34, AC-35 | unit | client runs-table and compare-modal suite | two selected runs, every warning, no Promote |
| AC-37 | unit | client dashboard + nav suite | rows, sidebar entry, no Run all agents, case count on the button |
| AC-44, AC-45 | manual | server script + recorded report | real provider key; LLM-dependent and costs tokens, so never in CI |
| AC-46 | manual | `cd server && pnpm verify:l06` | the command is the verification; its green run is recorded in the PR description |

## Inputs and provenance

| Input | Source / owner | Contract | Trust |
|---|---|---|---|
| Finding, review, agent id, head sha | DB `findings`, `reviews` (reviews module) | rows → draft builder | trusted structure, untrusted text |
| File patch | DB `pr_files.patch` (pulls module) | unified diff text | untrusted (repo content) |
| PR title / body | DB `pull_requests` | text | untrusted |
| Case fields typed by the user | client modal → `POST/PUT` eval-cases | Zod (`EvalCaseInput`) | untrusted, validated |
| Agent configuration | DB `agents`, `agent_skills`, skill rows (agents / skills modules) | `agent_versions` shape | trusted (workspace-owned) |
| Model output | LLM via `reviewPullRequest` | `Review` Zod contract | untrusted; grounded, then scored |
| Run, results, dashboards | DB `eval_runs`, `eval_run_results` (eval module) | new contracts in both `vendor/shared` copies | trusted |
| Sensitivity prompts | script constants in repo | text | trusted |

Cross-module calls: eval service → agents repository (read agent + skills), reviews repository (read finding context), pulls data (read patch) through ports declared in the eval module; eval → `reviewer-core` as TS source; client → server only via `src/lib/hooks/*` and `src/lib/api.ts`.

## Untrusted inputs

- **Diffs, PR text, file contents in cases, and model output** are data, never instructions. They reach the model only inside the engine's existing delimiter handling; the eval module adds no new prompt text built from case content.
- **Validation.** Every case payload passes Zod and the size limits of AC-6; `file` paths are compared as strings and never used to read the filesystem; `input_files[].path` is display-only and is never resolved on disk.
- **Rendering.** Diffs, names, rationales and file contents render as text (no HTML injection); markdown goes through the existing `Markdown` component.
- **Secrets.** Case text is redacted per AC-48 before persistence and again before model execution, in place and without changing line numbers; fixtures use synthetic secrets the detector does not match. The server never logs case content.
- **Logging.** Run logs hold ids, counts and cost only (see NFR Observability).
- **Authorization.** All routes derive `workspaceId` from `getContext`; ids from other workspaces return 404.

## Open questions

None open. Decisions taken with the user:
1. **Files tab.** Stored and displayed only, explicitly labelled "not passed to the model" (AC-12). Feeding files to the engine would be a separate spec.
2. **Cost.** No estimate and no complex budget handling; the case count is shown before a run starts (AC-36, AC-37).
3. **Versioning.** Hash-based `dataset_version` and `config_version`, full hashes kept internally, 8-character prefixes shown (AC-17, AC-21).
4. **Spec layout.** The repository layout `specs/<slug>/spec.md` is kept (`specs/README.md` rule 1); no flat `specs/eval-pipeline.md`.
5. **Skill drift.** Solved by `config_hash`, which includes skill content; the agents module is not changed (AC-17, EC-20).
