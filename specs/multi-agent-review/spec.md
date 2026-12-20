# Spec: Multi-Agent Review
Spec ID: multi-agent-review
Parent: none
Created: 2026-12-18
Status: approved
Supersedes: none

## Problem and user

**User:** a reviewer (workspace member) who runs several review agents on one PR and wants to compare their
verdicts side by side before acting on findings.

**Why now:** roadmap milestone M7 "Multi-agent review · Run Trace / Live Log · Persistent memory · per-agent stats"
(`README.md:89`). Run Trace and Live Log already exist; the multi-agent part does not.

**Packages:** `server` (multi-agent run service and routes, run estimates, grouping of findings, DB migration, a
small extension of the review executor), `client` (PR-page agent picker, Multi-Agent Review page with Configure run),
shared Zod contracts (both copies). The `ci/` and `agent-runner/` engines are out of bounds. Neither directory
exists in this worktree (Glob `{ci,agent-runner}/*` → no files), so nothing in this spec depends on them.

**Designs:**
- design: `/Users/olena/Desktop/Screenshot 2026-12-18 at 18.38.30.png`: results, Tabs + detail
- design: `/Users/olena/Desktop/Screenshot 2026-12-18 at 18.38.21.png`: results, Columns
- design: `/Users/olena/Desktop/Screenshot 2026-12-18 at 18.38.10.png`: Configure run, PR selected
- design: `/Users/olena/Desktop/Screenshot 2026-12-18 at 18.37.58.png`: Configure run, no PR selected
- design: `/Users/olena/Desktop/Screenshot 2026-12-18 at 18.37.53.png`: PR page, "Pick agents to run" dropdown

### Current implementation and verified gaps

| # | Fact | Evidence | Consequence |
|---|---|---|---|
| G1 | The PR page can run one agent or "all enabled" agents, nothing in between. `RunReviewDropdown` has exactly one consumer | `client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.tsx:54-82`; only import `PrDetailHeader.tsx:5,93` (Grep over `client/src`, `e2e`, `mcp/src`) | a picker replaces it; the old component can be deleted |
| G2 | The run request is `{ agentId? , all? }` only | `server/src/vendor/shared/contracts/platform.ts:276-279`, `server/src/modules/reviews/service.ts:46-57` | an arbitrary agent set cannot be sent |
| G3 | MCP starts reviews through `POST /pulls/:id/review { agentId }`; the API has no idempotency key | `mcp/src/api/client.ts:122`, `mcp/src/core/launch.ts:6` | `/review` must not change; idempotency is new |
| G4 | Agents run **sequentially**: `executeRuns` awaits each agent in a `for` loop | `server/src/modules/reviews/run-executor.ts:131-158` | the designs say "parallel fan-out", so bounded concurrency must be added |
| G5 | Each agent already has its own `agent_runs` row, trace, cost and failure handling; the diff and intent load once per launch | `service.ts:124-134`, `run-executor.ts:101-129,309-357,360-384` | isolation is reused |
| G6 | The agent execution has no tools and no file-system writes: reviewer-core has no `fs` or `child_process` import (Grep), prompts state "You have no tools" (`reviewer-core/src/intent/classify.ts:18`), the diff is loaded once and kept in memory (`server/src/modules/reviews/diff-loader.ts:21-39`), project docs are only read from the clone (`server/src/modules/project-context/service.ts:268-308`), and the per-agent logger is a new instance per run (`server/src/platform/run-logger.ts:45-47`) | as cited | in-process context isolation is enough; runtime git worktrees are not needed |
| G7 | `multi_agent_runs` exists with only `id, workspace_id, pr_id, ran_at` (cascade from workspace and PR); nothing reads or writes it; `agent_runs` has no link to it | `server/src/db/schema/runs.ts:8-53` | a migration is needed |
| G8 | `agent_runs.status` values: `running` (on create), `done`, `failed`, `cancelled`. `completeAgentRun` overwrites the status unconditionally. Stale `running` rows are reaped to `failed` on boot (status only, `error` stays null) | `server/src/modules/reviews/repository/run.repo.ts:105-112,135,142-170`; `server/src/app.ts:84` | the multi-run status follows these words; cancel/complete races must be guarded for linked runs |
| G9 | Contracts `MultiAgentRun`, `AgentColumn`, `Conflict`, `ConflictTake` exist but have no consumer (Grep over `server/src`, `client/src`, `mcp/src`, `e2e` finds only the two contract files) | `server/src/vendor/shared/contracts/observability.ts:22-86` | they can be reshaped without breaking clients |
| G10 | No "existing match rule" for cross-agent findings exists in this worktree; the only range logic is the grounding gate `rangeIntersects` | `reviewer-core/src/grounding.ts:41` | this spec defines a deterministic rule |
| G11 | A finding has `id, severity, category ('bug'\|'security'\|'perf'\|'style'\|'test'), title, file, start_line, end_line, rationale, suggestion, confidence, kind`. `kind` is a variant tag (`finding`, `secret_leak`, `lethal_trifecta`, …), not a rule id. **No structured issue/rule id exists** | `server/src/vendor/shared/contracts/findings.ts:11-20,47-62`; table `server/src/db/schema/reviews.ts:30-48` | matching uses title similarity, not a rule id |
| G12 | Finding actions: `accept` and `dismiss` work; `learn` and `reply` exist in `FindingActionKind` but return `400 invalid_action` | `findings.ts:82`, `server/src/modules/reviews/findings.ts:22-33`, `server/src/modules/reviews/routes.ts:143-149` | Learn stays a hook |
| G13 | There is no server route for eval cases or memory (Grep `app.(post\|get)('/(eval\|memory)` → none); evals live in the offline `evals/` package | — | "Turn into eval case" stays a hook |
| G14 | No pre-run estimate exists. Cost is recorded only when a run is `done`; failed or cancelled runs store `cost_usd = null` even if LLM calls happened. `duration_ms` is measured from the agent's own start, excluding shared pre-work. `agent_runs` keeps snapshots of `provider`, `model` and `source ('local'\|'ci')`, but not the agent version | `runs.ts:16-33`; `run-executor.ts:84-92,174,302,309-320,367-377`; `service.ts:125-131` | estimates come from history, filtered by provider/model; failed-run cost is unknown |
| G15 | PR intent is derived (or reused from cache) once per launch; its LLM cost is stored on the PR intent record, not on any agent run | `run-executor.ts:116-129`; `server/src/modules/intent/service.ts:102,317`; `server/src/vendor/shared/contracts/review-api.ts:78` | the intent cost is never part of the multi-run total, so it cannot be double-counted |
| G16 | `agent_runs` has no agent-name column, but every persisted trace stores `config.agent` (name), `provider` and `model`, on success and on failure | `run-executor.ts:322-330,487-495`; `runs.ts:37-42` | historical agent names come from the trace; no new snapshot is needed |
| G17 | `DELETE /runs/:id` deletes the run's reviews (by `reviews.run_id`, which has no FK) and then the run | `server/src/modules/reviews/routes.ts:107-111`; `run.repo.ts:78-91`; `reviews.ts:17-19` | linked runs need a guard |
| G18 | Cascades: workspace → everything; repo → PRs (`pulls.ts:12-14`); PR → `multi_agent_runs`, `reviews` (→ `findings`); PR → `agent_runs.pr_id` set null; agent → `agent_runs.agent_id` set null; `reviews.agent_id` has no FK | `runs.ts:10-14,46-51`; `reviews.ts:11-19,32-34`; `pulls.ts:9-14` | aggregate deletion goes through existing cascades |
| G19 | `/review` lets a single explicitly chosen agent run even when it is disabled; "all" means enabled only | `service.ts:50-55`; `RunReviewDropdown.tsx:51-53` | the multi-run accepts explicitly selected disabled agents |
| G20 | Transactions exist (`db.transaction`, `insertReviewWithFindings`); repository functions take a `Db` handle | `server/src/modules/reviews/repository/review.repo.ts:67-77`; `run.repo.ts:117-140` | parent and child rows can be created in one transaction |
| G21 | Run events and the cancel flag live in an in-memory `RunBus`, which implies one API process; the boot reaper marks **all** `running` rows failed; the dev stack starts one API process | `server/src/platform/sse.ts:4-30`; `run.repo.ts:105-112`; `AGENTS.md` (`./scripts/dev.sh` → API :3001) | concurrency caps and recovery are per-process; multi-replica is not supported |
| G22 | A shared secret-redaction function exists (`redactText`, classes `pem, sk, aws, github, slack, google, jwt, url_userinfo, assignment` + high-entropy tokens ≥ 32 chars), but run `error` text (`(err as Error).message`) is persisted, published over SSE and shown in toasts without redaction. No class masks short `Authorization`/`Bearer`/`x-api-key` header values | `server/src/modules/_shared/redact.ts:24-41,56-61`; `run-executor.ts:365-377`; `client/src/lib/hooks/reviews.ts:190` | redaction is a new requirement, plus a header-value rule on the run-error path |
| G27 | `DELETE /reviews/:id` deletes one review and its findings, whatever run produced it; the PR page calls it through `useDeleteReview` | `server/src/modules/reviews/routes.ts:134-140`; `client/src/lib/hooks/reviews.ts:82-88` | a linked review needs the same guard as a linked run |
| G23 | SSE `GET /runs/:id/events` replays the buffer and then streams live; `useRunEvents` resets events on every new subscription | `server/src/modules/reviews/routes.ts:48-92`, `client/src/lib/hooks/reviews.ts:169-217` | reconnect is reused |
| G24 | `p-queue` is already a server dependency | `server/src/platform/jobs.ts:1`, `server/src/modules/repo-intel/pipeline/full.ts:24` | no new dependency is needed |
| G25 | No `multi-agent` page and no NAV item exist; the shell maps `/multi-agent` to a nav key; i18n strings exist; cost formatting goes through `formatUsd()` | `client/src/vendor/ui/nav.ts:21-44`, `client/src/components/app-shell/helpers.ts:35`, `client/messages/en/runs.json:6-18,120-143`, `client/src/lib/format.ts:20` | page, route and NAV item are new |
| G26 | Seeded agents are General, Security and Performance Reviewer; `agents` has no icon, colour or persona field | `server/src/db/seed.ts:236-258`, `server/src/db/schema/agents.ts:9-34` | the design personas are illustrative |

### Build vs reuse

| Capability | Decision | What exactly |
|---|---|---|
| Agent execution (prompt, LLM, grounding, persistence, trace, cost) | **Reuse** | `ReviewService` + `ReviewRunExecutor`. No second engine |
| Bounded concurrency (per run + per process) | **Build (minimal extension)** | optional limits on the existing executor using `p-queue`; `/review` keeps concurrency 1 and no queue |
| Multi-agent run creation, idempotency, lifecycle | **Build** | new multi-agent run module on `multi_agent_runs` + link column on `agent_runs` |
| Pre-run estimates | **Build** | estimate route over `agent_runs` history + client total helper |
| Cross-agent grouping | **Build** | deterministic, conservative, computed at read time, never stored |
| PR-page picker, Configure run, results page, NAV item | **Build** | client; `RunReviewDropdown` deleted |
| SSE live log, `RunTraceDrawer`, `LiveLogStream`, cancel route | **Reuse** | unchanged except error redaction (AC-105, AC-107) |
| Accept / Dismiss | **Reuse** | `POST /findings/:id/(accept\|dismiss)` |
| Learn / Turn into eval case | **Hook only** | disabled buttons, no back end |
| Runtime git worktrees, distributed scheduling | **Not built** | see G6, G21 |

## Goals / Non-goals

Goals:
1. A user launches 1–8 agents on one PR in one action from the PR page or from Configure run, safely under retries, without changing `/review` or MCP (AC-1–AC-8, AC-38–AC-50, AC-68–AC-74, AC-96–AC-98, AC-110).
2. Agents of one launch run concurrently under a per-run and a per-process limit, with isolated failures and safe cancellation (AC-9–AC-15, AC-75–AC-82, AC-113; NFR-1, NFR-3).
3. Before launch the user sees per-agent and total time/cost estimates from comparable history, and never sees invented or zero-filled numbers (AC-22–AC-26, AC-95).
4. A launch is persisted atomically as one multi-agent run with an aggregate status, actual elapsed time and a truthful cost. It survives a reload, an SSE reconnect and a server restart, and its history stays intact (AC-16–AC-21, AC-62–AC-65, AC-83–AC-86, AC-102–AC-103, AC-109, AC-111).
5. Users compare agents in Columns and Tabs + detail and see where findings at the same code location differ. Deterministic disagreements are kept apart from coverage differences (AC-27–AC-37, AC-51–AC-61, AC-87–AC-94, AC-104, AC-108, AC-112).
6. Finding → agent run → multi-agent run attribution stays queryable for later Per-Agent Stats (AC-36).

AC-114 to AC-173 were split out of earlier criteria (one `shall` each). Each serves the goal of the criterion it
came from; the Verification matrix names that origin ("split from AC-N").

Non-goals:
- Compose Review drawer.
- Changes in `ci/` or `agent-runner/`. Runtime git worktrees.
- Memory and eval back ends. "Learn" and "Turn into eval case" are disabled hooks only.
- "Reply to author" on the multi-agent page.
- A "Cancel all" button and any UI to delete a multi-agent run.
- New agent personas (Junior Mentor, Customer-Facing, Architecture), agent icons, colours or a persona field.
- A per-agent "why I did not flag" note (no such data).
- LLM, embedding or external-API matching. Semantic contradiction detection.
- Storing the grouping result.
- Per-Agent Stats screen.
- Cluster-wide concurrency caps, distributed recovery, multi-replica deployment (deferred, G21).
- Recording the accrued LLM cost of failed or cancelled agent runs (the executor stores `null`, G14; deferred).

## User stories

- **US-1** As a reviewer on a PR page, I want to pick several agents in the run dropdown and start them in one click, so that I do not have to choose between one agent and all of them.
- **US-2** As a reviewer, I want a Configure run page where I pick a PR and agents and see the expected time and cost before I start, so that I can control spend.
- **US-3** As a reviewer, I want the agents I launch together to run in parallel, fail independently and be stored as one multi-agent run, so that one bad agent does not cost me the others and I can reopen the comparison later.
- **US-4** As a reviewer, I want a Columns view with one live column per agent (status, time, cost, score, findings, View trace), so that I can follow the parallel runs and compare at a glance.
- **US-5** As a reviewer, I want a Tabs + detail view with full finding details (confidence, suggested fix, actions), so that I can act on one agent's findings.
- **US-6** As a reviewer, I want a "Where agents disagree" block that groups findings by code location with each agent's state, so that I see real disagreements apart from mere coverage differences.
- **US-7** As a maintainer of agent quality, I want every finding to keep its agent and multi-agent run attribution, so that per-agent stats can be computed later.

## Acceptance criteria (EARS)

### Architecture and data flow

```mermaid
sequenceDiagram
  participant UI as client (picker / Configure run)
  participant API as multi-agent run routes
  participant MAS as MultiAgentRunService
  participant DB as Postgres
  participant EX as ReviewRunExecutor (existing, + limits)
  participant Q as per-run queue (L) → process queue (G)
  UI->>API: GET /agents/run-estimates
  UI->>API: POST /pulls/:id/multi-agent-run {agent_ids} + Idempotency-Key
  API->>MAS: validate, workspace scope
  MAS->>DB: idempotency lookup (workspace, key)
  alt same key, same payload
    MAS-->>UI: 200 existing MultiAgentRun
  else new launch
    MAS->>DB: BEGIN; insert multi_agent_runs; insert N agent_runs (linked); COMMIT
    Note over MAS,DB: unique violation (running on PR) → ROLLBACK → 409
    MAS->>EX: start execution after COMMIT (no open transaction)
    MAS-->>UI: 200 MultiAgentRun (columns queued/running)
    EX->>EX: diff + intent once
    EX->>Q: each agent waits for a per-run slot, then a process slot
    Q->>EX: run agent (skip if cancelled while queued)
    EX->>DB: per agent: started_at, review + findings + trace + cost + status
    EX-->>MAS: all settled → finalize once (idempotent)
  end
  UI->>API: GET /multi-agent-runs/:id (poll 4 s) + SSE /runs/:runId/events per queued/running column
  Note over MAS,DB: on boot: existing reaper, then finalize still-running multi-runs (recovered_at, completed_at null)
  Note over API,DB: DELETE /runs/:id or /reviews/:id of a linked run → 409; PR/repo/workspace deletion cascades
```

Ownership (onion layers): the new multi-agent run module owns `multi_agent_runs`, idempotency, creation of the
parent and child rows in one transaction, finalization, the grouping function and the estimate aggregation. The
child-row insert keeps the shape of `createAgentRun` (`run.repo.ts:117-140`). Execution is started through the
reviews module's service entry point with the committed run ids; the multi-agent module never calls the reviews
repository directly. Grouping and estimate arithmetic are pure domain functions with no I/O.

Deployment assumption **A1**: one API process per database (G21). Concurrency caps and boot recovery are
per-process. Running several API replicas against one database is unsupported for this feature (Accepted limitations L3).

### Data model and API contracts

DB (additive migration, generated with `pnpm db:generate`):
- `agent_runs.multi_agent_run_id`: nullable FK to `multi_agent_runs.id`, `ON DELETE SET NULL` (applies when a parent row is deleted, e.g. through a PR cascade), indexed. Null for every run not started through a multi-agent run, including all `/review` runs.
- `agent_runs.started_at`: nullable timestamptz, set when a multi-agent agent run gets its execution slots. It stays null while queued and for every `/review` run.
- `multi_agent_runs` gains:
  - `status`: not null, one of `running | done | partial | failed`, default `running`.
  - `completed_at`: nullable timestamptz, set only by normal finalization.
  - `recovered_at`: nullable timestamptz, set only by boot recovery.
  - `agent_count`, `concurrency_limit`: not null int.
  - `idempotency_key`: nullable text.
  - `request_hash`: nullable text, a hash of PR id + `agent_ids` in request order.
- Partial unique index on `multi_agent_runs(pr_id) WHERE status = 'running'`.
- Unique index on `multi_agent_runs(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
- Backfill: any pre-existing `multi_agent_runs` row gets `status = 'failed'`, `agent_count = 0`, `concurrency_limit = 1` (none are expected, G7).
- Retention: a multi-agent run and its links live until its PR, repo or workspace is deleted (existing cascades, G18). There is no TTL and no delete route.

Contracts (`contracts/observability.ts`, both copies byte-identical):
- `MultiAgentRunRequest`: `agent_ids`, an array of 1–8 distinct UUID strings.
- `MultiAgentRunStatus`: enum `running | done | partial | failed`.
- `CostStatus`: enum `complete | partial | unknown`.
- `AgentColumn` (reshaped, identified by `run_id`):
  - `run_id`, `agent_id` nullable, `agent_name` nullable (trace snapshot first, then the current agent row), `provider`/`model` nullable (from `agent_runs`).
  - `status` enum `queued | running | done | failed | cancelled`, `error` nullable (redacted).
  - `verdict`/`score`/`summary`/`duration_ms`/`cost_usd` nullable.
  - `findings`: array of the existing `FindingRecord`.
- `FindingGroup` (replaces `Conflict`): `id`, `file` (normalized), `start_line`, `end_line` (span of members), `title`, `kind` enum `conflict | coverage_gap | agreement`, `conflict_reasons` (array of `severity | category`, empty unless `conflict`), `pending` boolean, `takes[]`.
- `GroupTake` (replaces `ConflictTake`, identified by `run_id`): `run_id`, `agent_id` nullable, `agent_name` nullable, `state` enum `flagged | did_not_flag | pending | failed | cancelled`, `severity` nullable, `category` nullable, `finding_ids` (all of that run's findings in the group; empty unless `flagged`).
- `MultiAgentRun` (reshaped):
  - Identity and status: `id`, `pr_id`, `pr_number` nullish, `ran_at`, `status`.
  - Timing: `completed_at` nullable, `recovered_at` nullable, `elapsed_ms` nullable.
  - Limits: `agent_count`, `concurrency_limit`, `global_concurrency_limit`.
  - Cost: `total_cost_usd` nullable, `cost_status`, `cost_known_count`.
  - Data: `columns`, `groups`, `ungrouped_finding_ids`.
- `MultiAgentRunSummary`: `id`, `ran_at`, `status`, `agent_count`, `elapsed_ms` nullable, `total_cost_usd` nullable, `cost_status`.
- `AgentRunEstimates`: `concurrency_limit`, `global_concurrency_limit`, `window` (= 10), and `agents[]` of `{ agent_id, provider, model, duration_sample_size, avg_duration_ms nullable, cost_sample_size, avg_cost_usd nullable }`.
- Explicit nulls are kept: "unknown" is `null`, never `0`.

Routes (all workspace-scoped through `getContext`):
- `POST /pulls/:id/multi-agent-run`: body `MultiAgentRunRequest`, optional header `Idempotency-Key` → `MultiAgentRun`. Rate limit 10 per minute.
- `GET /multi-agent-runs/:id` → `MultiAgentRun`.
- `GET /pulls/:id/multi-agent-runs` → `MultiAgentRunSummary[]`, newest first.
- `GET /agents/run-estimates` → `AgentRunEstimates`.
- Changed: `DELETE /runs/:id` refuses linked runs (AC-83), and `DELETE /reviews/:id` refuses reviews of linked runs (AC-109). Both behave as before for standalone runs.

Migration requirements:
- Additive only. No existing column changes type or nullability, and no existing row is deleted.
- Pre-existing `multi_agent_runs` rows are backfilled per AC-111. Pre-existing `agent_runs` rows get `multi_agent_run_id = null` and `started_at = null`, so they stay standalone.
- Rollback: application code is reverted first. The added columns and indexes are inert for old code (old code never reads them), so they may stay. Removing them needs a new forward migration; no down migration is assumed.

#### Launch, atomicity and idempotency (US-1, US-2, US-3)

- **AC-1** (US-3) WHEN `POST /pulls/:id/multi-agent-run` receives a valid `agent_ids` list for a PR of the caller's workspace that has no running multi-agent run, the multi-agent run routes shall respond `200` with a `MultiAgentRun` whose `status` is `running`, whose `agent_count` equals the list length (1 to 8), whose `concurrency_limit` and `global_concurrency_limit` equal the configured L and G, and whose `columns` follow request order, each with `status` `queued` or `running`.
- **AC-2** (US-3, US-7) WHEN a multi-agent run is accepted, the multi-agent run service shall persist, in one database transaction, exactly one `multi_agent_runs` row and exactly one `agent_runs` row per requested agent, each with `multi_agent_run_id` equal to the new row's id.
- **AC-3** (US-3) IF `agent_ids` is empty, has more than 8 items, contains a duplicate or contains a non-UUID value, THEN the route shall respond `400` with error code `invalid_multi_agent_request` and create no rows.
- **AC-4** (US-3) IF any id in `agent_ids` is not an agent of the caller's workspace, THEN the route shall respond `404` with error code `agent_not_found` and create no rows.
- **AC-5** (US-3) IF the PR does not exist in the caller's workspace, THEN the route shall respond `404` and create no rows.
- **AC-6** (US-3) IF a multi-agent run with `status = 'running'` already exists for the PR and the request does not replay that run's idempotency key, including when two requests race, THEN the route shall respond `409` with error code `multi_agent_run_in_progress` and `details.multi_agent_run_id` set to the running one, leaving no new `multi_agent_runs` or `agent_runs` rows.
- **AC-7** (US-3) IF a client sends more than 10 requests to `POST /pulls/:id/multi-agent-run` within 1 minute, THEN the server shall respond `429` to the excess requests.
- **AC-8** (US-1) The server shall keep the request and response shapes of `POST /pulls/:id/review` unchanged.
- **AC-114** (US-1) WHEN `POST /pulls/:id/review` starts runs, the review executor shall run them one at a time outside the multi-agent queues, leaving `multi_agent_run_id` and `started_at` null.
- **AC-110** (US-1) WHEN `POST /pulls/:id/review` is called with `{ agentId }` as the MCP `startReview` call does (`mcp/src/api/client.ts:122`), the reviews route shall return a body that parses with the existing `ReviewRunResponse` contract and contains exactly one run for that agent.
- **AC-68** (US-3) IF any insert in the creation transaction fails (unique violation, FK error, connection loss), THEN the multi-agent run service shall roll back the whole request, leaving no `multi_agent_runs` or `agent_runs` row of it and starting no execution.
- **AC-69** (US-3) The multi-agent run service shall start background execution only after the creation transaction has committed.
- **AC-115** (US-3) WHILE any LLM call of a multi-agent run is in progress, the multi-agent run service shall hold no database transaction open.
- **AC-70** (US-3) WHEN the request carries an `Idempotency-Key` already stored in the same workspace with the same PR id and the same `agent_ids` in the same order, the route shall respond `200` with that existing multi-agent run in its current state (any status) and create no rows.
- **AC-71** (US-3) IF the request carries an `Idempotency-Key` already stored in the same workspace with a different PR id or different `agent_ids`, THEN the route shall respond `422` with error code `idempotency_key_reused` and create no rows.
- **AC-72** (US-3) IF the `Idempotency-Key` header is present but empty, longer than 128 characters or contains characters outside `[A-Za-z0-9_-]`, THEN the route shall respond `400` with error code `invalid_idempotency_key`.
- **AC-73** (US-3) WHERE a request has no `Idempotency-Key`, the route shall treat it as a new launch (subject to AC-6).
- **AC-116** (US-3) WHEN two workspaces send the same `Idempotency-Key`, the route shall treat the two keys as independent and create a run in each.
- **AC-74** (US-1, US-2) The client shall generate a new UUID `Idempotency-Key` for each user launch action and send that same key again on every retry of that action (network error, lost response).

#### Concurrency and failure isolation (US-3)

Limits: per-run `L = MULTI_AGENT_CONCURRENCY` (default 4, 1–8) and per-process `G = MULTI_AGENT_GLOBAL_CONCURRENCY`
(default 8, 1–32). An agent first takes a slot in its run's queue (FIFO in request order) and then a slot in the
process queue (FIFO in the order agents became eligible). It is **active** only while it holds both slots, and it
is **queued** before that. Slots are always taken in this order and released when the agent ends, so no wait
cycle (deadlock) can form. A run never has more than L agents waiting in the process queue, which keeps one run
from starving the others.

- **AC-9** (US-3) WHILE a multi-agent run executes, the review executor shall have at most L of its agents active at any moment.
- **AC-75** (US-3) WHILE one or more multi-agent runs execute in the API process, the review executor shall have at most G multi-agent agents active at any moment, summed over all runs.
- **AC-76** (US-3) WHEN two multi-agent runs on different PRs execute at the same time, the review executor shall respect both AC-9 for each run and AC-75 for their sum while bringing both runs to a terminal status.
- **AC-77** (US-3) The review executor shall grant free process slots in the order in which agents became eligible (got their per-run slot).
- **AC-117** (US-3) WHILE an agent is queued, the review executor shall exclude it from the active counts limited by L and G.
- **AC-78** (US-1) The review executor shall run agents started through `POST /pulls/:id/review` (UI or MCP) outside both multi-agent queues, so they neither wait for nor consume multi-agent slots.
- **AC-10** (US-3) WHEN a multi-agent run has N ≥ 2 agents and min(L, G) ≥ 2 with free slots, the review executor shall start the second agent's execution before the first agent's LLM call resolves.
- **AC-11** (US-3) The review executor shall load the PR diff and the PR intent once per multi-agent run and give every agent the same diff.
- **AC-12** (US-3) IF one agent's execution throws (LLM error, missing provider key, timeout), THEN the review executor shall mark only that `agent_runs` row `failed` with its `error`, while every other agent still persists its review, findings, trace, `cost_usd` and final status.
- **AC-13** (US-3) The review executor shall persist one `run_traces` document per agent run.
- **AC-118** (US-3) The review executor shall keep each agent's trace free of log lines from another agent's per-agent stage (shared diff/intent lines are allowed).
- **AC-14** (US-4) WHILE an agent of a multi-agent run is queued, the review executor shall keep its `started_at` null.
- **AC-119** (US-4) WHEN an agent of a multi-agent run becomes queued, the review executor shall publish one `info` event `Queued — waiting for a free slot` on that agent's run stream.
- **AC-113** (US-4) WHEN a queued agent of a multi-agent run obtains both its per-run and its process slot, the review executor shall set its `started_at` to the current time before resolving its provider.
- **AC-120** (US-4) The multi-agent run routes shall report a linked agent run whose stored status is `running` as `queued` while its `started_at` is null, and as `running` once it is set.
- **AC-15** (US-3) The server shall use `MULTI_AGENT_CONCURRENCY` as the per-run limit L, defaulting to 4 when it is not set.
- **AC-121** (US-3) IF `MULTI_AGENT_CONCURRENCY` is not an integer from 1 to 8, THEN config loading shall fail at boot with an error that names `MULTI_AGENT_CONCURRENCY`.
- **AC-79** (US-3) The server shall use `MULTI_AGENT_GLOBAL_CONCURRENCY` as the process limit G, defaulting to 8 when it is not set.
- **AC-122** (US-3) IF `MULTI_AGENT_GLOBAL_CONCURRENCY` is not an integer from 1 to 32, THEN config loading shall fail at boot with an error that names `MULTI_AGENT_GLOBAL_CONCURRENCY`.

#### Cancellation and lifecycle (US-3)

- **AC-80** (US-3) IF an agent run of a multi-agent run is cancelled (`POST /runs/:id/cancel`) while it is queued, THEN the review executor shall skip its execution (no provider resolution, no LLM call).
- **AC-123** (US-3) WHEN the review executor skips a queued agent run because it was cancelled, it shall leave that run's status `cancelled`.
- **AC-124** (US-3) WHEN the review executor skips a queued agent run because it was cancelled, it shall pass the freed queue position to the next queued agent of the same run.
- **AC-81** (US-3) IF a linked agent run is cancelled while active, THEN the review executor shall continue the other agents of that multi-agent run.
- **AC-125** (US-3) WHEN a completion write arrives for a linked agent run that already has a terminal status, the reviews repository shall leave the stored status unchanged.
- **AC-16** (US-3) WHEN the last agent run of a multi-agent run reaches `done`, `failed` or `cancelled`, the multi-agent run service shall set `completed_at` to the current time.
- **AC-126** (US-3) WHEN the multi-agent run service finalizes a multi-agent run, it shall set `status` to `done` if every agent run is `done`, to `partial` if at least one is `done` and at least one is `failed`/`cancelled`, and to `failed` if none is `done`.
- **AC-82** (US-3) WHEN finalization of a multi-agent run is attempted again (repeated or concurrent call), the multi-agent run service shall leave the first terminal `status`, `completed_at` and `recovered_at` unchanged.
- **AC-17** (US-3) IF background execution of a multi-agent run throws before finalization, THEN the multi-agent run service shall mark its agent runs still `running` as `failed` and finalize the multi-agent run by the AC-126 rules.
- **AC-18** (US-3) WHEN the API process boots, the multi-agent run service shall finalize every multi-agent run still `running` by the AC-126 status rules, after the existing stale-run reaper.
- **AC-127** (US-3) WHEN boot recovery finalizes a multi-agent run, the multi-agent run service shall set its `recovered_at` to the boot time, leaving `completed_at` and `elapsed_ms` null.
- **AC-19** (US-3, US-4) WHEN `GET /multi-agent-runs/:id` is called, the route shall return one column per linked agent run, with `provider` and `model` taken from that agent run's own row, including findings of `done` agents when the status is `partial`.
- **AC-128** (US-3, US-4) WHEN `GET /multi-agent-runs/:id` is called, the route shall set `total_cost_usd` to the sum of every non-null `cost_usd` of the linked agent runs, whatever their status, or to null when none is known.
- **AC-129** (US-3, US-4) WHEN `GET /multi-agent-runs/:id` is called, the route shall set `elapsed_ms` to `completed_at − ran_at`, or to null while `running` or when the run was recovered.
- **AC-86** (US-3, US-4) The multi-agent run service shall set `cost_status` to `complete` when every linked agent run is terminal with a non-null `cost_usd`, to `unknown` when no linked run has a non-null `cost_usd`, and to `partial` otherwise, with `cost_known_count` = the number of linked runs with a non-null `cost_usd`.
- **AC-20** (US-3) WHEN `GET /pulls/:id/multi-agent-runs` is called, the route shall return `MultiAgentRunSummary` items for that PR ordered by `ran_at` descending.
- **AC-21** (US-3) IF the requested multi-agent run or PR is not in the caller's workspace, THEN the multi-agent run routes shall respond `404`.

#### Historical integrity (US-3, US-7)

- **AC-83** (US-3) IF `DELETE /runs/:id` targets an agent run whose `multi_agent_run_id` is not null, THEN the reviews route shall respond `409` with error code `run_in_multi_agent_run` and delete nothing.
- **AC-84** (US-3) WHEN `DELETE /runs/:id` targets an agent run whose `multi_agent_run_id` is null, the reviews route shall delete the run and its reviews exactly as before this feature.
- **AC-85** (US-3) WHEN a PR, its repo or its workspace is deleted, the database shall remove that PR's `multi_agent_runs` rows through the existing cascades without being blocked by AC-83 or AC-109.
- **AC-130** (US-3) WHEN a `multi_agent_runs` row is removed, the database shall set `multi_agent_run_id` to null on every surviving `agent_runs` row that pointed to it.
- **AC-109** (US-3) IF `DELETE /reviews/:id` targets a review whose `run_id` belongs to an agent run with a non-null `multi_agent_run_id`, THEN the reviews route shall respond `409` with error code `review_in_multi_agent_run`, leaving the review and its findings in place.
- **AC-131** (US-3) WHEN `DELETE /reviews/:id` targets a review of a standalone run, the reviews route shall delete the review and its findings as before this feature.
- **AC-111** (US-3) WHEN the migration is applied to a database that already holds `multi_agent_runs` and `agent_runs` rows, it shall set the pre-existing `multi_agent_runs` rows to `status = 'failed'`, `agent_count = 0`, `concurrency_limit = 1`, with `completed_at`, `recovered_at` and `idempotency_key` null.
- **AC-132** (US-3) WHEN the migration is applied, it shall leave every pre-existing `agent_runs` row standalone (`multi_agent_run_id = null`, `started_at = null`) with all its other values unchanged.

### Estimation strategy (US-2)

History of the agent across the whole workspace, any PR. Only rows with `status = 'done'`, `source = 'local'` and
the same `provider` and `model` as the agent's current configuration count, so runs of other models are never
mixed in. The window is the last 10 such rows by `ran_at`. Duration and cost are separate metrics, each with its
own sample size. A metric with sample size 0 is `null`.

Totals (client helper):
- Cost: the sum of known per-agent cost means. `cost_status` is `complete` if every selected agent is known, `partial` if some are, `unknown` if none are.
- Duration: the makespan of selected agents in selection order on min(L, G) slots, assigned to the earliest-free slot. It is computed only when every selected agent has a known duration (`known`); otherwise the duration is `partial` or `unknown`, and no number is shown or zero-filled.

The estimate covers the historical agent execution phase. It is not a guaranteed end-to-end time: it excludes
waiting for process slots taken by other runs and the shared diff/intent pre-work (G14).

- **AC-22** (US-2) WHEN `GET /agents/run-estimates` is called, the route shall return, for every agent of the workspace, its current `provider` and `model` and, over its last 10 `done`, `local` agent runs with that provider and model: `duration_sample_size` and `avg_duration_ms` (mean of non-null `duration_ms`), `cost_sample_size` and `avg_cost_usd` (mean of non-null `cost_usd`), plus `concurrency_limit`, `global_concurrency_limit` and `window: 10`.
- **AC-23** (US-2) IF a metric's sample size is 0 for an agent, THEN the route shall return `null` for that metric's average (never `0`).
- **AC-95** (US-2) The estimate route shall exclude runs whose `provider` or `model` differs from the agent's current configuration, runs with `source = 'ci'` and runs whose status is not `done`.
- **AC-24** (US-2) The client estimate helper shall return the total cost as the sum of the known `avg_cost_usd` values with a `cost_status`.
- **AC-133** (US-2) The client estimate helper shall return the total duration as the makespan on min(`concurrency_limit`, `global_concurrency_limit`) slots when every selected agent has a known `avg_duration_ms`, and `null` with a `duration_status` of `partial` or `unknown` otherwise.
- **AC-25** (US-2) WHILE the cost estimate is `partial`, Configure run shall show the known subtotal followed by `runs.estimate.costPartial` (with known/total counts).
- **AC-134** (US-2) WHILE the duration estimate is `partial` or `unknown` and the cost estimate is not `unknown`, Configure run shall show `runs.estimate.durationUnknown` in place of any duration number.
- **AC-135** (US-2) WHILE both the cost and the duration estimate are `unknown`, Configure run shall show `runs.estimate.noData` in place of the totals.
- **AC-26** (US-2, US-4) Configure run and the picker shall prefix every estimated value with `≈`.
- **AC-136** (US-2) Configure run and the picker shall attach to each estimate the tooltip `runs.estimate.scope` ("historical agent-phase estimate; excludes queue wait and shared pre-work").
- **AC-137** (US-4) The results page shall show actual `elapsed_ms` and `total_cost_usd` without the `≈` prefix.

### Findings grouping and conflict semantics (US-6, US-7)

Definitions (pure, deterministic, no LLM, embeddings or external calls; computed at read time from persisted
findings; findings are never changed, merged or deleted):

1. **Input:** findings of the linked agent runs whose status is `done`.
2. **Path normalization:**
   - Replace `\` with `/`, remove leading `./` segments repeatedly, collapse repeated `/`, and remove one leading `/`.
   - Case is preserved and compared exactly, because git paths are case-sensitive.
   - A path is **invalid** if it is empty after normalization, contains a `..` segment, or starts with a drive letter (`^[A-Za-z]:`).
3. **Range validity:** valid when `start_line` and `end_line` are integers, `start_line ≥ 1` and `end_line ≥ start_line`. A one-line range `[n, n]` is valid. `start > end` is invalid and is never swapped.
4. **Ungroupable:** a finding with an invalid path or range. It stays in its column and is listed in `ungrouped_finding_ids`.
5. **Overlap:** inclusive, `s1 ≤ e2 AND s2 ≤ e1`.
6. **Title tokens:**
   - Unicode lower-case.
   - Split on every run of characters that are not letters or digits (`[^\p{L}\p{N}]+`).
   - Drop tokens shorter than 3 characters.
   - Drop the fixed stop-word list `the, and, for, with, from, into, that, this, are, was, has, have, not`.
   - Deduplicate into a set.
7. **Title similarity:** Jaccard `|A∩B| / |A∪B|`. If either set is empty, the similarity is "no match".
8. **Match (pairwise):** same normalized path AND overlapping valid ranges AND title Jaccard ≥ 0.5 (inclusive). No structured issue/rule id exists (G11). Category is **not** a match condition, alone or combined. It is only an additional signal, used to classify an already matched group (item 12).
9. **Conservative grouping (complete-link, greedy, deterministic):**
   - Sort groupable findings by (normalized path, `start_line`, `end_line`, the run's position in request order, finding `id`), all ascending.
   - Walk them in that order. Put each finding into the earliest-created existing group in which it matches **every** member; if no such group exists, start a new group.
   - Each finding belongs to exactly one group. Example: A~B, B~C, A≁C gives {A, B} and {C}.
10. **Group identity and span:** group `id` = the `id` of its first member in sort order. `start_line`/`end_line` = min/max of member ranges. `title` = the title of the representative: the highest severity, then the earliest in sort order.
11. **Take per linked agent run (by `run_id`):**
    - `flagged`: the run has ≥ 1 finding in the group; `finding_ids` lists all of them; `severity`/`category` come from that run's representative.
    - Otherwise `did_not_flag` if the run is `done`, `pending` if it is `queued`/`running`, `failed` or `cancelled` per its status.
12. **Kind:**
    - `conflict`: ≥ 2 `flagged` takes whose representatives differ in severity (reason `severity`) and/or category (reason `category`). This is a deterministic disagreement among matched findings, not semantic contradiction detection.
    - `coverage_gap`: not a conflict, ≥ 1 `flagged` and ≥ 1 `did_not_flag`. Absence of a finding is a coverage difference, never a conflict.
    - `agreement`: everything else.
    - `pending` = at least one take is `pending`.
13. **Output order:** `conflict`, then `coverage_gap`, then `agreement`; within a kind by normalized path, `start_line`, then group `id`.

- **AC-27** (US-6) The grouping function shall build only groups in which every pair of members matches (complete-link).
- **AC-138** (US-6) WHEN the grouping function receives findings A, B, C in that sort order with A~B, B~C and A≁C, it shall return the groups {A, B} and {C}.
- **AC-88** (US-6) The grouping function shall compare paths only after the normalization above, so `./src/a.ts`, `src//a.ts` and `src\a.ts` equal `src/a.ts`, while `Src/a.ts` does not.
- **AC-89** (US-6) IF a finding has an invalid path or an invalid range (including `start_line > end_line` or `start_line < 1`), THEN the grouping function shall leave it out of every group and list its id in `ungrouped_finding_ids`.
- **AC-90** (US-6) IF the title token set of either finding is empty after tokenization, THEN the grouping function shall treat the pair as not matching.
- **AC-91** (US-6) WHEN two findings have the same path, overlapping ranges and a title Jaccard of exactly 0.5, the grouping function shall treat them as matching.
- **AC-139** (US-6) WHEN two findings have the same path and overlapping ranges but a title Jaccard below 0.5, the grouping function shall treat them as not matching.
- **AC-92** (US-6) WHEN two findings share path, overlapping lines and `category: 'security'` but have unrelated titles (Jaccard < 0.5, e.g. "Hardcoded Stripe secret key in commit" vs "SQL injection via unsanitized id"), the grouping function shall place them in different groups.
- **AC-28** (US-6) The grouping function shall give each linked agent run exactly one take per group, keyed by `run_id`.
- **AC-140** (US-6) The grouping function shall assign `did_not_flag` only to runs whose status is `done`.
- **AC-29** (US-6) WHEN a linked run is `queued` or `running`, the grouping function shall give it the take `pending`.
- **AC-141** (US-6) WHILE any take of a group is `pending`, the grouping function shall set the group's `pending` to `true`.
- **AC-142** (US-6) WHEN a linked run is `failed` or `cancelled`, the grouping function shall give it the take `failed` or `cancelled` respectively.
- **AC-30** (US-6) The grouping function shall set `kind: 'conflict'` only when at least two `flagged` takes have representatives that differ in severity or category.
- **AC-143** (US-6) WHEN the grouping function marks a group as `conflict`, it shall list each differing dimension (`severity`, `category`) in `conflict_reasons`.
- **AC-31** (US-6) The grouping function shall set `kind: 'coverage_gap'` for a non-conflict group with at least one `flagged` and at least one `did_not_flag` take, and `kind: 'agreement'` for any other group.
- **AC-37** (US-6) WHEN the grouping function is given the same findings and statuses in any input order, it shall return the same groups, ids, members, takes and output order.
- **AC-35** (US-6, US-7) The multi-agent run service shall keep every original finding (id, agent attribution, severity, confidence, suggestion, action state) in its own run's column regardless of grouping.
- **AC-144** (US-6, US-7) The grouping function shall reference findings only by their original ids, never by copies.
- **AC-36** (US-7) The server shall be able to resolve, for every finding of a multi-agent run, its agent id (`reviews.agent_id`), its agent run (`reviews.run_id`) and its multi-agent run id (`agent_runs.multi_agent_run_id`) in one query.
- **AC-87** (US-4, US-6) WHEN two agents used in one multi-agent run have been deleted, the results shall still show two distinct columns and two distinct takes per group, keyed by their `run_id`s and labelled with each run's trace snapshot name (`run_traces.trace.config.agent`), or `runs.column.deletedAgent` when no trace exists.
- **AC-112** (US-6) The grouping function shall set each group's `id` to the id of its first member in sort order, `start_line`/`end_line` to the minimum start and maximum end of its members, and `title` to the title of its representative (highest severity, then earliest in sort order).

### UI states

#### PR-page agent picker (US-1)

- **AC-38** (US-1) The PR page header shall render the agent picker in place of `RunReviewDropdown`.
- **AC-145** (US-1) The picker shall list every workspace agent with a checkbox.
- **AC-146** (US-1) WHEN the picker opens, it shall preselect the enabled agents.
- **AC-147** (US-1) The picker shall show each disabled agent unchecked by default, with the hint `runs.picker.disabled`.
- **AC-98** (US-1, US-2) The multi-agent run route shall accept an explicitly selected disabled agent, as `/review` does for one explicit agent (G19).
- **AC-148** (US-1, US-2) WHEN the user checks a disabled agent in the picker or in Configure run, the client shall include it in the launch request.
- **AC-39** (US-1, US-2) The picker shall show, for each agent, `≈ {duration}` from its `avg_duration_ms`, or `runs.estimate.noData` when that value is null.
- **AC-40** (US-1) The picker shall label its button `Run multi-agent review ({N})` with N = checked agents.
- **AC-149** (US-1) WHILE N = 0 or N > 8, the picker shall disable its run button.
- **AC-41** (US-1) WHEN the user clicks "Clear", the picker shall uncheck every agent.
- **AC-150** (US-1) WHEN the user clicks "Configure agents…" in the picker, the client shall navigate to `/agents`.
- **AC-42** (US-1) WHEN the user clicks the enabled run button, the client shall send `POST /pulls/:id/multi-agent-run` with the checked ids in list order and, on `200`, navigate to `/repos/:repoId/multi-agent?pr={prId}&run={id}`.
- **AC-44** (US-1) WHILE the PR is merged or closed, the picker shall keep the existing merged/closed warning (`prReview.runReview.mergedWarning`) and still allow a run.

#### Shared launch behaviour (picker and Configure run) (US-1, US-2)

- **AC-96** (US-1, US-2) WHILE a launch request is pending, the picker and Configure run shall show the run button in a loading state, keep it disabled, and send no second request on further clicks.
- **AC-43** (US-1, US-2) IF a launch from the picker or from Configure run returns `409 multi_agent_run_in_progress`, THEN the client shall show the toast `runs.errors.inProgress` and navigate to `/repos/:repoId/multi-agent?pr={prId}&run={details.multi_agent_run_id}`.
- **AC-97** (US-1, US-2) IF a launch returns `400`, `404`, `422`, `429` or fails at network level, THEN the client shall show `runs.errors.invalid`, `runs.errors.notFound` (and refetch agents), `runs.errors.keyReused`, `runs.errors.rateLimited` or `runs.errors.network` respectively, keep the selection, and for a network failure offer a Retry that resends with the same `Idempotency-Key`.

#### Configure run (US-2)

- **AC-45** (US-2) The client shall serve Configure run at `/repos/:repoId/multi-agent/new`, with a PR select filled from the repo's pulls (`usePulls`, `client/src/lib/hooks/core.ts:105`) and preselected from the `pr` query parameter when it belongs to that repo.
- **AC-46** (US-2) WHILE no PR is selected, Configure run shall show the "Pick a pull request first" empty state in the agents area.
- **AC-151** (US-2) WHILE no PR is selected, Configure run shall disable the run button.
- **AC-47** (US-2) WHILE a PR is selected, Configure run shall list every workspace agent as a card with a checkbox, the agent name, `agents.description` and its estimate `≈ {duration} · ≈ {cost}` (or `runs.estimate.noData`), plus a "Select all" action.
- **AC-48** (US-2) Configure run shall show the button `Run multi-agent review ({N})` followed by the total estimate from AC-24/AC-25 and the mode text from AC-100.
- **AC-152** (US-2) WHILE N = 0 or N > 8, Configure run shall disable the run button.
- **AC-49** (US-2) IF the workspace has no agents, THEN Configure run shall show `runs.page.noAgents` with a CTA to `/agents`.
- **AC-50** (US-2) WHEN the launch from Configure run returns `200`, the client shall navigate to `/repos/:repoId/multi-agent?pr={prId}&run={id}`.
- **AC-101** (US-2, US-4) WHILE estimates, the run, or the run history are loading, the page shall show a loading state in the affected area.
- **AC-153** (US-2, US-4) IF the estimates, run or run-history request fails, THEN the affected area shall show `runs.errors.loadFailed` with a Retry action that repeats the request.
- **AC-154** (US-2) IF the estimates request fails, THEN Configure run and the picker shall keep the run button enabled according to AC-149/AC-151/AC-152.

#### Results page (US-4, US-5, US-6)

- **AC-51** (US-4) WHEN `/repos/:repoId/multi-agent` is opened with `pr` and `run`, the results page shall show that run.
- **AC-155** (US-4) WHEN `/repos/:repoId/multi-agent` is opened with only `pr`, the results page shall show that PR's newest run.
- **AC-156** (US-4) WHEN `/repos/:repoId/multi-agent` is opened with a `pr` that has no run, the results page shall show `runs.page.noRun` with a CTA to Configure run.
- **AC-157** (US-4) WHEN `/repos/:repoId/multi-agent` is opened without `pr`, the results page shall show `runs.page.noRun.bodySelect` with a CTA to Configure run.
- **AC-99** (US-4) IF the `run` in the URL belongs to a PR other than `pr`, or `pr` does not belong to the repo `repoId`, THEN the results page shall show `runs.page.notFound` and render no data of that run.
- **AC-52** (US-4) The results header shall show the PR number and title, a "Configure run" button, the agent count, the mode text (AC-100), the actual `elapsed` (or `runs.page.running` while running, or `runs.page.recovered` when `recovered_at` is set), and the cost by `cost_status`: `{cost} total` (complete), `runs.page.costPartial` with `{cost}` and `{known}/{total}` (partial), or `runs.page.costUnknown`.
- **AC-158** (US-4) The results header shall attach to the cost the tooltip `runs.page.costScope`, which states that the shared intent cost is excluded.
- **AC-100** (US-2, US-4) The client shall show "parallel fan-out (limit {min(L, G)})" only when N ≥ 2 and min(L, G) ≥ 2, `runs.page.singleAgent` whenever N = 1 regardless of L and G, and `runs.page.sequential` when N ≥ 2 and min(L, G) = 1.
- **AC-53** (US-3) The results page shall offer a run selector listing the PR's runs from `GET /pulls/:id/multi-agent-runs`.
- **AC-159** (US-3) WHEN the user selects a run in the run selector, the results page shall set the `run` query parameter to that run's id.
- **AC-54** (US-4) The results page shall offer a Columns / Tabs toggle with `aria-pressed` on the active option, stored in the `view` query parameter.
- **AC-160** (US-4) WHEN `view` is missing or is neither `columns` nor `tabs`, the results page shall show the Columns view.
- **AC-161** (US-4) WHEN the user switches the view, the results page shall render the other view without a new request to the server.
- **AC-55** (US-4) The Columns view shall render one column per `run_id`.
- **AC-162** (US-4) The Columns view shall show in each column header the agent label (AC-87), a generic icon, a status badge (`queued | running | done | failed | cancelled`), `duration_ms`, `cost_usd` through `formatUsd` (or `—`) and a score ring (or `—`).
- **AC-163** (US-4) The Columns view shall list in each column its findings (severity, title, `file:start_line`) above a footer with "View trace" and the findings count.
- **AC-56** (US-4) IF an agent run is `failed` or `cancelled`, THEN its column shall show the run's redacted `error` text, or `runs.column.failedNoReason` when `error` is null, together with "View trace" and no score.
- **AC-57** (US-5) The Tabs view shall render one tab per `run_id` with its score.
- **AC-164** (US-5) The Tabs view shall show in the active tab a summary card (score, summary, duration, cost, View trace) above that run's findings.
- **AC-165** (US-5) WHEN the user expands a finding in the Tabs view, the client shall show its severity, category, `file:start_line-end_line`, confidence as a whole percent, rationale, the suggested fix when `suggestion` is non-null, and the action buttons.
- **AC-58** (US-5) WHEN the user clicks Accept or Dismiss on a finding, the client shall call `POST /findings/:id/accept` or `POST /findings/:id/dismiss` with that finding's original id and show the returned state without a page reload.
- **AC-104** (US-5, US-6) WHEN a finding's action state changes, the Columns and Tabs views shall both show the new state.
- **AC-166** (US-5, US-6) WHEN one finding's action state changes, the results page shall leave the action state of every other finding in its group unchanged.
- **AC-167** (US-5) WHEN the results page is reloaded after a finding action, it shall show the persisted action state of that finding.
- **AC-59** (US-5) The Tabs detail shall render "Learn" and "Turn into eval case" as disabled buttons that stay keyboard-focusable and expose the tooltips `runs.actions.learnSoon` and `runs.actions.evalSoon` through `aria-describedby`.
- **AC-168** (US-5) WHEN "Learn" or "Turn into eval case" is activated, the client shall send no request.
- **AC-60** (US-5) The Tabs detail shall not render a "Reply to author" button.
- **AC-61** (US-4, US-5) WHEN the user clicks "View trace" in a column or tab, the results page shall open `RunTraceDrawer` for that column's `run_id`.

#### Disagreement block (US-6)

- **AC-32** (US-6) WHILE "Show only conflicts" is off, the "Where agents disagree" block shall list the `conflict` groups and then the `coverage_gap` groups in the output order of grouping definition 13.
- **AC-169** (US-6) WHILE "Show only conflicts" is on, the "Where agents disagree" block shall list only the `conflict` groups.
- **AC-33** (US-6) IF the block has no group to show for the current toggle state, THEN it shall show `runs.conflicts.empty` (toggle off) or `runs.conflicts.emptyConflicts` (toggle on).
- **AC-34** (US-6) IF fewer than 2 linked agent runs are `done`, THEN the block shall show `runs.conflicts.needTwo` and no groups.
- **AC-93** (US-6) WHERE `ungrouped_finding_ids` is not empty, the block shall show `runs.conflicts.ungrouped` with their count.
- **AC-94** (US-6) For each `flagged` take, the block shall show the representative severity and, through an expander, every original finding of that take in the group (title, `file:start_line-end_line`, severity).
- **AC-108** (US-6) The block shall label take states with `runs.conflicts.flagged`, `runs.conflicts.didNotFlag`, `runs.conflicts.pending`, `runs.conflicts.failed` and `runs.conflicts.cancelled`, and conflict reasons with `runs.conflicts.reason.severity` / `runs.conflicts.reason.category`.

#### Live status, reload and reconnect (US-4)

- **AC-62** (US-4) WHILE the multi-agent run's `status` is `running`, the results page shall refetch `GET /multi-agent-runs/:id` every 4000 ms.
- **AC-170** (US-4) WHEN the multi-agent run's `status` is no longer `running`, the results page shall stop refetching it.
- **AC-102** (US-4) IF one refetch fails while the status is `running`, THEN the results page shall keep the last data and attempt the next refetch 4000 ms later.
- **AC-63** (US-4) WHILE a column's status is `queued` or `running`, the column shall subscribe to `GET /runs/:run_id/events` and show the latest event's `msg` as its live line.
- **AC-64** (US-4) WHEN the results page is reloaded or an SSE connection reopens during a run, the page shall restore every column's status from `GET /multi-agent-runs/:id`, reset that column's events, and rebuild the live line from the replayed buffer, with no `(run_id, seq)` shown twice.
- **AC-103** (US-4) WHEN a column leaves `queued`/`running`, or the page unmounts, the client shall close that column's SSE connection.
- **AC-65** (US-4) WHEN a column's status changes to `done`, the page shall show that agent's findings, score and cost without a page reload.

#### Security, navigation, cleanup, contracts

- **AC-105** (US-3, US-4) The multi-agent run routes shall return each agent run's `error` only after passing it through `redactText` (`server/src/modules/_shared/redact.ts:61`).
- **AC-107** (US-4) The server shall redact the `msg` of every `error`-kind run event before it is buffered, streamed on `GET /runs/:id/events` or persisted as the run's `error`, for multi-agent and standalone runs alike. Redaction means `redactText` plus a header-value rule that replaces with `[REDACTED]` the value after `Authorization:`, `Bearer ` and `x-api-key:` (case-insensitive). The rule applies only on this run-error path; the shared `REDACTION_PATTERNS` stay unchanged.
- **AC-171** (US-4) WHEN the server redacts an error-kind event, it shall keep the event's `runId`, `seq`, `kind`, `t` and `data` unchanged.
- **AC-66** (US-4) The app NAV shall contain a "Multi-Agent Review" item linking to `/repos/:repoId/multi-agent`, highlighted on that route.
- **AC-106** (US-1) After the picker replaces it, the client shall contain no `RunReviewDropdown` directory, import or test.
- **AC-172** (US-1) The picker's tests shall cover the former `RunReviewDropdown` smoke cases: render, merged warning, agent list and the Configure agents link.
- **AC-173** (US-1) The client messages shall no longer contain the `prReview.runReview.*` keys that the picker does not use (`client/messages/en/prReview.json`).
- **AC-67** (US-3) `server/src/vendor/shared` and `client/src/vendor/shared` shall be byte-identical after the contract changes, as checked by `scripts/check-contracts.sh`.

## Edge cases

| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | One agent fails (missing provider key, LLM error, provider 429) | Only that column is `failed`; the others complete; status becomes `partial`; cost becomes `partial` | AC-12, AC-16, AC-126, AC-128, AC-56, AC-86 |
| EC-2 | Diff load fails before any agent starts (`run-executor.ts:77-113`) | Every column is `failed` with the same reason; status becomes `failed` | AC-16, AC-126, AC-56 |
| EC-3 | Only 1 agent selected | Run of 1; block shows `needTwo`; text `singleAgent` | AC-1, AC-34, AC-100, AC-149 |
| EC-4 | Agent has no comparable history | `noData` for that agent; cost/duration totals partial or unknown, never 0 | AC-23, AC-24, AC-133, AC-25, AC-134 |
| EC-5 | All selected agents lack history | `noData` | AC-135 |
| EC-6 | PR with an empty diff | Existing executor behaviour; no special path | AC-12, AC-16, AC-126 |
| EC-7 | Re-launch while a run on the PR is running (other tab, new key) | `409`; client navigates to the running run | AC-6, AC-43 |
| EC-8 | Agent deleted after the run | Column labelled from the trace snapshot | AC-87 |
| EC-9 | No PR selected on Configure run (design shows an active button) | Empty state; button disabled | AC-46, AC-151 |
| EC-10 | No agents / none checked / more than 8 checked | Empty state or disabled button | AC-149, AC-152, AC-49 |
| EC-11 | Agent queued, running, failed or cancelled in a group | `pending` / `failed` / `cancelled`, never `did_not_flag` | AC-140, AC-29, AC-141, AC-142 |
| EC-12 | Matched findings with equal severity and category | `agreement`, not in the block | AC-31, AC-32 |
| EC-13 | One agent flags, others completed without flagging | `coverage_gap`; hidden when "Show only conflicts" is on | AC-31, AC-32, AC-169 |
| EC-14 | Server restarts mid-run | Agent runs reaped; run finalized with `recovered_at`, `completed_at` null | AC-18, AC-127, AC-52 |
| EC-15 | User cancels one active agent | Column `cancelled`; others continue; late completion does not overwrite | AC-81, AC-125, AC-126 |
| EC-16 | More than 10 launches per minute | `429` and toast | AC-7, AC-97 |
| EC-17 | N > L (8 agents, limit 4) | At most 4 active; others `queued`; estimate uses the makespan | AC-9, AC-14, AC-119, AC-120, AC-133 |
| EC-18 | SSE drops mid-run | Reconnect resets and replays; statuses from polling | AC-63, AC-64 |
| EC-19 | Long titles and paths, many findings, more than 4 columns | Truncation with full-value `title`; horizontal scroll | AC-55 (NFR-6) |
| EC-20 | Run id from another workspace or unknown | `404` → not-found state | AC-21, AC-51, AC-153 |
| EC-21 | Background execution crashes after commit | Remaining rows `failed`; run finalized | AC-17 |
| EC-22 | PR (or repo, or workspace) deleted | Multi-agent runs removed by cascade; surviving `agent_runs` unlinked; not blocked by the 409 rule | AC-85, AC-130 |
| EC-23 | Some linked runs have unknown cost (failed, cancelled, still running) | Known sum shown as `partial` with counts; never presented as complete | AC-128, AC-86, AC-52 |
| EC-24 | A concurrency config value is invalid | Boot fails naming the variable | AC-121, AC-122 |
| EC-25 | HTTP response lost after commit; client retries with the same key | `200` with the same run; no new rows | AC-70, AC-74 |
| EC-26 | Retry with the same key after the first run finished | `200` with the finished run; no new run | AC-70 |
| EC-27 | User deliberately launches again after completion | New key → new run | AC-74, AC-1 |
| EC-28 | Same key, different agents or PR | `422 idempotency_key_reused` | AC-71 |
| EC-29 | DB failure in the middle of creation | Full rollback, no execution | AC-68 |
| EC-30 | A~B, B~C, A≁C | {A, B} and {C} | AC-27, AC-138 |
| EC-31 | Two different security issues on the same lines | Separate groups | AC-92 |
| EC-32 | Finding with invalid path or `start_line > end_line` | Ungrouped, still in its column, counted | AC-89, AC-93 |
| EC-33 | Title made only of short tokens or stop-words | No title match | AC-90 |
| EC-34 | Two agents of one run deleted | Two distinct columns and takes by `run_id` | AC-87 |
| EC-35 | Queued agent cancelled before getting a slot | No LLM call; status stays `cancelled`; slot passes on | AC-80, AC-123, AC-124 |
| EC-36 | Cancel races completion | First terminal status stays | AC-125 |
| EC-37 | Finalization runs twice | No change | AC-82 |
| EC-38 | Two multi-agent runs on different PRs at once | Per-run and process limits hold; both finish | AC-76 |
| EC-39 | Agent's provider/model changed | Old history excluded; `noData` until new runs | AC-95, AC-23 |
| EC-40 | URL `run`/`pr`/`repoId` mismatch | Not-found state | AC-99 |
| EC-41 | Provider error text containing a key | `[REDACTED]` in API, SSE and toasts | AC-105, AC-107 |
| EC-42 | Disabled agent explicitly selected | Sent by the client and accepted by the route | AC-98, AC-148, AC-147 |
| EC-43 | One poll fails during a run | Polling continues | AC-102 |
| EC-44 | `DELETE /runs/:id` on a linked run | `409 run_in_multi_agent_run` | AC-83 |
| EC-45 | Double click on Run | One request | AC-96 |
| EC-46 | Process slots busy with another PR's run | Agents of the new run stay `queued` (FIFO) | AC-75, AC-77, AC-117, AC-14, AC-120 |
| EC-47 | User deletes a review of a linked run from the PR page Review Runs list | `409 review_in_multi_agent_run`; the existing error toast is shown; nothing is deleted. Standalone reviews still delete | AC-109, AC-131 |
| EC-48 | Database already holds `multi_agent_runs` rows (from before this feature) when migrating | Rows become `failed` with 0 agents and never block a new launch through the running-per-PR index; existing agent runs stay standalone | AC-111, AC-132, AC-6 |
| EC-49 | Agent deleted while its run is queued or running | Execution continues with the in-memory agent row; the column keeps its `run_id`; the label comes from the trace snapshot | AC-87, AC-113 |

## Non-functional requirements

- **NFR-1 Concurrency:**
  - Per run: at most `MULTI_AGENT_CONCURRENCY` active agents (1–8, default 4).
  - Per API process: at most `MULTI_AGENT_GLOBAL_CONCURRENCY` (1–32, default 8).
  - At most 8 agents per run. Launch route limited to 10 requests/min.
  - `/review` stays sequential and outside the multi-agent queues.
  - Scope is per process (A1); there is no cluster-wide cap.
- **NFR-2 Latency:**
  - `POST /pulls/:id/multi-agent-run`: within 500 ms (p95, local, excluding LLM time).
  - `GET /multi-agent-runs/:id`: within 300 ms for 8 agents × 50 findings.
  - Grouping 400 findings: under 50 ms (complete-link is O(n²) per file at most).
- **NFR-3 Real parallelism:** for N ≤ min(L, G) agents with free slots, all N agent executions shall start before the first LLM call resolves, so the agent phase takes about one agent's latency, not N of them.
- **NFR-4 Determinism:** grouping and the estimate helper are pure; the same input gives the same output (AC-37).
- **NFR-5 Observability:**
  - One structured log line at start (ids, agent count, L, G) and one at finalization (status, elapsed_ms, counts per status, `recovered`).
  - One log line per agent with its queued time.
  - No prompt, diff, finding text, raw provider error or secrets.
- **NFR-6 Accessibility:**
  - Checkboxes, the mode toggle, tabs (`role="tablist"`, arrow keys), expanders and the conflicts switch work by keyboard.
  - Status is never shown by colour alone.
  - Disabled controls expose their reason through `aria-describedby`.
- **NFR-7 i18n:** all new UI text lives in `client/messages/en/runs.json` (and `shell.json` for NAV). The old `runs.page.meta` "fan-out via p-queue" string is replaced.
- **NFR-8 Compatibility:**
  - Unchanged: `POST /pulls/:id/review`, `RunRequest`, `ReviewRunResponse`, the MCP tools and single-agent execution behaviour (AC-8, AC-78).
  - `DELETE /runs/:id` changes only for linked runs (AC-83/AC-84).
  - Error redaction (AC-107) masks secrets without changing event shapes.
  - The reshaped observability contracts have no existing consumer (G9).
- **NFR-9 Dependencies:** no new runtime dependency; queues use the existing `p-queue` (G24); no Redis or distributed scheduler.
- **NFR-10 Transactions:** the creation transaction contains only inserts (1 + N rows); no network or LLM call happens inside it.

## Dependencies and rollout

Order:
1. Contracts in both `vendor/shared` copies (AC-67). MCP typecheck stays green.
2. DB migration (additive): link column, `started_at`, the new `multi_agent_runs` columns, both partial unique indexes, and the backfill of pre-existing rows (AC-111). Run `pnpm db:migrate`; migrations are not applied on boot. See "Migration requirements" for the rollback assumptions.
3. Config values `MULTI_AGENT_CONCURRENCY` and `MULTI_AGENT_GLOBAL_CONCURRENCY` with Zod validation.
4. Error redaction at the run-event/error boundary (AC-105, AC-107).
5. Executor extension. All new parameters are optional, with defaults equal to today's behaviour:
   - per-run limit and process queue;
   - queued-cancel check and first-terminal-wins for linked runs;
   - `started_at`.
6. Multi-agent run module: atomic creation, idempotency, finalization and recovery after the existing reaper (`server/src/app.ts:84`), grouping function, estimate aggregation, routes registered in `src/modules/index.ts`. Then the `DELETE /runs/:id` guard.
7. Client: hooks in `src/lib/hooks/*` → estimate helper → picker replacing `RunReviewDropdown` in `PrDetailHeader` → Configure run → results page → NAV item.
8. Delete `RunReviewDropdown` (directory, test, unused keys) after the picker lands (AC-106). `useRunReview` stays because it wraps the unchanged `/review` route; the plan decides whether it still has a caller and removes it if not.

No feature flag: the new routes and page are additive. The only changed behaviour on existing screens is the
PR-page picker (AC-38).

Rollback: revert the client, then the server. The migration is additive, so the new columns and indexes can stay
unused. Dropping them needs a new migration.

Risks:
- **R1** Provider rate limits grow with concurrent calls. A provider 429 fails only that agent (AC-12). L and G can be lowered by config.
- **R2** Spend: up to 8 agents per launch and G per process. The estimate is shown before launch, and the caps and the rate limit bound spend.
- **R3** Multi-replica deployment would break the per-process caps and let one instance's boot recovery finalize another instance's live runs. This is unsupported (A1, Accepted limitations L3).
- **R4** `RunTraceDrawer` lives under the PR route. Reusing it from a new route needs a cross-route import or a move to a shared folder (plan decision).
- **R5** The cost of failed or cancelled agents is unknown (G14), so totals with failures are `partial`, never complete (Accepted limitations L2).
- **R6** Estimates do not distinguish agent prompt versions (the version is not stored on `agent_runs`, G14). They are filtered by provider and model only.
- **R7** AC-107 changes standalone runs too (secrets in error text become `[REDACTED]`). Event shapes stay the same (Accepted limitations L1).
- **R8** AC-109 adds a `409` to `DELETE /reviews/:id` for reviews of linked runs. The PR-page Review Runs list shows the existing error toast for those reviews (Accepted limitations L4).
- **R9** EC-49 assumes the executor keeps using the agent row it loaded before the deletion. This matches today's code, which passes `AgentRow` objects into `executeRuns` (`run-executor.ts:60-66`).

Design deviations (decided):
- **D1** "fan-out via worktrees" → "parallel fan-out (limit N)". Isolation is in-process (G6).
- **D2** Design personas, icons and colours → real agent names and one generic icon (G26).
- **D3** "Architecture: did not flag" for an agent that was not run → only linked runs have takes (AC-28).
- **D4** Per-agent "did not flag" notes are not shown.
- **D4a** Configure run cards show `agents.description`, not the last run summary.
- **D5** Run button with no PR → disabled (AC-46).
- **D6** "Reply to author" → not rendered (AC-60). "Learn" and "Turn into eval case" → disabled (AC-59).
- **D7** The results header shows actual values; the "≈" estimates appear only before launch (AC-26).
- **D8** The picker shows the run mode (parallel, single, sequential) instead of always "parallel" (AC-100).

Integration points for later homework:
- Memory: `FindingActionKind` already lists `learn` (`findings.ts:82`), and `actOnFinding` returns `400 invalid_action` for it (`server/src/modules/reviews/findings.ts:31-32`).
- Evals: no eval-case route exists (G13).
- Per-Agent Stats (`AgentStats`, `observability.ts:96-119`): accept/dismiss timestamps plus the AC-36 attribution.

## Accepted limitations

Decided by the user on 2026-12-18. These are deliberate decisions, not open items.

- **L1 Redaction for all review runs (AC-105, AC-107, AC-171).** Error redaction applies to every review run: standalone `/review` runs (UI and MCP) and multi-agent runs. It is an agreed security exception to the legacy behaviour. What does not change: API contracts, the SSE event shape, HTTP status codes and MCP contracts. Only secret values inside error text become `[REDACTED]`.
- **L2 Cost of failed or cancelled runs (AC-19, AC-86, AC-128, AC-52).**
  - The executor keeps its current behaviour: a failed or cancelled agent run stores `cost_usd = null` (G14). The multi-agent run reports it through `cost_status` (`partial` or `unknown`) and never invents a value.
  - Recording the cost already spent before a failure or cancellation is a separate improvement and is deferred.
  - The shared intent-classification cost is **excluded** from `total_cost_usd`. It is stored on the PR intent record, not on any agent run (G15). The intent may also be reused from cache across launches. Including it would either double-count it or attribute it to the wrong launch. The results header says so through the `runs.page.costScope` tooltip (AC-158).
- **L3 Single API process (A1; AC-75, AC-18, AC-127).** The MVP supports one API process per database. Out of scope: multiple API replicas, distributed concurrency limits and distributed recovery.
- **L4 Deleting reviews of linked runs (AC-109, AC-131, AC-83, AC-84, AC-85, AC-130).**
  - `DELETE /reviews/:id` for a review that belongs to an agent run linked to a multi-agent run returns `409 review_in_multi_agent_run`, like `DELETE /runs/:id` for a linked run.
  - Reviews and runs of standalone runs are deleted as before.
  - Cascade deletion of a workspace, repo or PR is not blocked.
  - Otherwise, the historical integrity of a multi-agent run is preserved: its findings and their attribution stay in place.

## Verification

Test conventions for this feature:
- **Concurrency and race tests** use a fake LLM whose calls return deferred promises that the test resolves explicitly, plus counters of in-flight calls. Ordering is asserted from recorded start/finish events. No `sleep`, no wall-clock timeouts as synchronisation.
- **Time** is frozen only where behaviour depends on it (`completed_at`, `recovered_at`, polling with fake timers).
- **The outside world** is mocked through `server/src/adapters/mocks.ts`; no real provider keys.
- **Integration tests** (`*.it.test.ts`) run against Postgres with all migrations applied.

### Acceptance criteria matrix

| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | integration | server `*.it.test.ts` | seeded workspace, PR; N=1 and N=8 agents; mock LLM via `src/adapters/mocks.ts` |
| AC-2 | integration | server it | same; count rows and links |
| AC-3 | integration | server it | empty, 9 ids, duplicate, non-UUID |
| AC-4 | integration | server it | agent of another workspace |
| AC-5 | integration | server it | unknown PR id |
| AC-6 | integration | server it | existing running row; two parallel POSTs with different keys |
| AC-7 | integration | server it | 11 requests within 1 min |
| AC-8 | integration | server it | `POST /review {all:true}`, 2 agents: sequential, null link, null `started_at` |
| AC-9 | unit | server executor, fakes | deferred fake LLM; cases L=1 / N=3, L=4 / N=8 (N > L), L=4 / N=2; max active per run |
| AC-10 | unit | server executor, fakes | L=2, 2 agents; agent 2 starts before agent 1 resolves |
| AC-11 | unit | server executor, fakes | diff loader and intent spies called once |
| AC-12 | unit | server executor, fakes | fake LLM throws for agent 2 of 3 |
| AC-13 | unit | server executor, fakes | inspect saved traces of 2 agents |
| AC-14 | unit | server executor, fakes | L=1, 2 agents; `started_at` null and queued event for agent 2 |
| AC-15 | unit | server config | unset → L=4; "6" → L=6 |
| AC-16 | unit | server service, fake repo | status matrices |
| AC-17 | unit | server service, fakes | executor rejects |
| AC-18 | integration | server it | rows left `running`; boot routine; `recovered_at` set, `completed_at` null |
| AC-19 | integration | server it | done (cost), failed (null), running (null) runs |
| AC-20 | integration | server it | 3 runs on one PR |
| AC-21 | integration | server it | other-workspace run id |
| AC-22 | integration | server it | agent with 12 done local runs of the same model + 1 failed |
| AC-23 | integration | server it | agent with no runs; agent with null costs only |
| AC-24 | unit | client `lib` helper | N ≤ slots, N > slots, one unknown duration, partial cost |
| AC-25 | unit | client RTL Configure run | mocked estimates with nulls |
| AC-26 | unit | client RTL Configure run + results header | mocked fetch |
| AC-27 | unit | server grouping | positive: "Retry-After header omitted on 429" vs "Missing Retry-After header on 429 response" on overlapping lines (Jaccard 4/6) → one group; A~B, B~C, A≁C → {A,B},{C}; non-overlap and different-file negatives |
| AC-28 | unit | server grouping | runs done, done, failed |
| AC-29 | unit | server grouping | queued, running, cancelled runs |
| AC-30 | unit | server grouping | severity-only and category-only differences |
| AC-31 | unit | server grouping | coverage gap and agreement fixtures |
| AC-32 | unit | client RTL disagree block | all kinds; toggle |
| AC-33 | unit | client RTL disagree block | no groups, toggle off/on |
| AC-34 | unit | client RTL disagree block | 1 done run |
| AC-35 | integration | server it | grouped findings keep fields and stay in their columns; row counts unchanged |
| AC-36 | integration | server it | attribution query on a seeded run |
| AC-37 | unit | server grouping | shuffled input, 3 permutations |
| AC-38 | unit | client RTL picker | enabled/disabled agents |
| AC-39 | unit | client RTL picker | estimates with nulls |
| AC-40 | unit | client RTL picker | 0, 3, 9 checked |
| AC-41 | unit | client RTL picker | Clear; Configure agents link |
| AC-42 | e2e | `e2e/` browser flow | seeded PR + 2 agents, mock LLM; picker → results URL |
| AC-43 | unit | client RTL picker + Configure run | mocked 409 in both |
| AC-44 | unit | client RTL picker | merged PR |
| AC-45 | unit | client RTL Configure run | `pr` of this repo and of another repo |
| AC-46 | unit | client RTL Configure run | no PR |
| AC-47 | unit | client RTL Configure run | 3 agents, Select all |
| AC-48 | unit | client RTL Configure run | 0 and 9 checked |
| AC-49 | unit | client RTL Configure run | no agents |
| AC-50 | unit | client RTL Configure run | mocked 200; router push |
| AC-51 | unit | client RTL results | each URL combination |
| AC-52 | unit | client RTL results | running, done, recovered; cost complete/partial/unknown |
| AC-53 | unit | client RTL results | 2 runs in list |
| AC-54 | unit | client RTL results | toggle; invalid `view`; no extra fetch |
| AC-55 | unit | client RTL Columns | queued, done columns |
| AC-56 | unit | client RTL Columns | failed with error, failed with null error, cancelled |
| AC-57 | unit | client RTL Tabs | finding with and without suggestion |
| AC-58 | unit | client RTL Tabs | mocked accept/dismiss; request uses original id |
| AC-59 | unit | client RTL Tabs | focus + activate disabled buttons; no fetch; tooltip via aria-describedby |
| AC-60 | unit | client RTL Tabs | button absent |
| AC-61 | unit | client RTL results | View trace passes `run_id` |
| AC-62 | unit | client RTL results, fake timers | running → done |
| AC-63 | unit | client RTL Columns, mocked EventSource | queued and running columns |
| AC-64 | unit | client RTL results, mocked EventSource | remount mid-run; replayed duplicate seq |
| AC-65 | unit | client RTL results | refetch flips to done |
| AC-66 | unit | client app-shell NAV test | NAV key and href |
| AC-67 | manual | `scripts/check-contracts.sh` (CI `contracts.yml`) | script, not a test file |
| AC-68 | integration | server it | inject failure on the 2nd child insert; no rows remain; executor not started |
| AC-69 | unit | server service, fakes | start hook observed only after the commit promise resolves; fake tx closed before start |
| AC-70 | integration | server it | same key while running and after done; also two concurrent same-key requests |
| AC-71 | integration | server it | same key, different agent_ids; same key, different PR |
| AC-72 | integration | server it | empty, 129-char, `a b` keys |
| AC-73 | integration | server it | no key twice after completion; same key in two workspaces |
| AC-74 | unit | client RTL picker | network error then Retry: same header value; second click after success: new value |
| AC-75 | unit | server executor, fakes | G=3, two runs of 3 agents (L=2); max active total |
| AC-76 | unit | server executor, fakes | same as AC-75; both runs reach terminal status |
| AC-77 | unit | server executor, fakes | G=1, two runs; order of starts equals eligibility order |
| AC-78 | unit | server executor, fakes | `/review` job runs while process slots are full |
| AC-79 | unit | server config | unset → G=8; "16" → G=16 |
| AC-80 | unit | server executor, fakes | L=1; cancel agent 2 while queued; fake LLM never called for it |
| AC-81 | unit | server executor, fakes | cancel then fake completion; status stays `cancelled` |
| AC-82 | integration | server it | finalize twice and concurrently; values unchanged |
| AC-83 | integration | server it | DELETE linked run → 409; row and reviews remain |
| AC-84 | integration | server it | DELETE standalone run → run and reviews deleted |
| AC-85 | integration | server it | delete PR row; multi run gone; agent_runs unlinked |
| AC-86 | unit | server service | cost matrices complete/partial/unknown |
| AC-87 | integration | server it | run with 2 agents, delete both agents; 2 columns, snapshot names |
| AC-88 | unit | server grouping | path normalization table incl. case |
| AC-89 | unit | server grouping | `..`, drive letter, empty path, start>end, start 0 |
| AC-90 | unit | server grouping | titles of short tokens / stop-words only |
| AC-91 | unit | server grouping | Jaccard exactly 0.5 and 0.49; one-line ranges touching at one line |
| AC-92 | unit | server grouping | two unrelated security titles on the same lines |
| AC-93 | unit | client RTL disagree block | 2 ungrouped ids |
| AC-94 | unit | client RTL disagree block | take with 2 findings; expander shows both |
| AC-95 | integration | server it | runs with other model, `source='ci'`, failed: all excluded |
| AC-96 | unit | client RTL picker + Configure run | pending mutation; second click sends nothing |
| AC-97 | unit | client RTL picker | mocked 400/404/422/429/network |
| AC-98 | integration | server it | disabled agent explicitly selected → 200 |
| AC-99 | unit | client RTL results | run of other PR; PR of other repo |
| AC-100 | unit | client RTL results + Configure run | N=1 with L, G ≥ 2; N=1 with L=G=1; N=3 with L=1 or G=1; N=3, L=4, G=8 |
| AC-101 | unit | client RTL Configure run + results | loading and failing estimate/run/history requests; Run still enabled |
| AC-102 | unit | client RTL results, fake timers | one failed refetch, then success |
| AC-103 | unit | client RTL Columns, mocked EventSource | close on done and on unmount |
| AC-104 | unit | client RTL results | accept in Tabs → Columns shows accepted; sibling in group unchanged; refetch keeps state |
| AC-105 | integration | server it | run error containing a key-shaped token → `[REDACTED]` in response |
| AC-106 | unit | client (Grep-based test or typecheck) + RTL picker | no `RunReviewDropdown` import; picker covers moved cases |
| AC-108 | unit | client RTL disagree block | all state and reason labels |
| AC-107 | unit | server run logger / executor, fakes | error events containing `sk-…` (≥ 20 chars), `Authorization: Bearer abc123`, `x-api-key: k1` → buffered, streamed and persisted redacted; event fields unchanged |
| AC-109 | integration | server it | review of a linked run → 409, rows remain; review of a standalone run → deleted |
| AC-110 | integration | server it + `mcp` unit | server: `POST /review {agentId}` body parses with `ReviewRunResponse`, 1 run; mcp: `startReview` parses that recorded body |
| AC-111 | integration | server it | DB migrated to the migration before this feature, one `multi_agent_runs` row + one `agent_runs` row inserted, then migrated to latest; assert backfilled values. If the harness cannot stop at an intermediate migration, the plan must provide that step (no manual fallback) |
| AC-112 | unit | server grouping | group of 3 findings with different ranges and severities: id, span, title |
| AC-113 | unit | server executor, fakes | L=1, 2 agents; agent 2's `started_at` set only after agent 1 resolves and before its provider is resolved |
| AC-114 | integration | server it | split from AC-8: `POST /review {all:true}`, 2 agents, deferred fake LLM: agent 2 starts only after agent 1 settles; link and `started_at` null |
| AC-115 | unit | server service, fake tx | split from AC-69: fake tx records open/close; assert closed before the first fake LLM call starts |
| AC-116 | integration | server it | split from AC-73: same key in two workspaces → two runs |
| AC-117 | unit | server executor, fakes | split from AC-77: L=1, G=1, 3 agents; active counter stays 1 while 2 are queued |
| AC-118 | unit | server executor, fakes | split from AC-13: 2 agents; agent A's trace has no agent-B per-agent line |
| AC-119 | unit | server executor, fakes | split from AC-14: L=1, 2 agents; exactly one queued event on agent 2's stream |
| AC-120 | integration | server it | split from AC-113: running row with `started_at` null → `queued`; set → `running` |
| AC-121 | unit | server config | split from AC-15: 0, 9, "x" → boot error naming the variable |
| AC-122 | unit | server config | split from AC-79: 0, 33, "x" → boot error naming the variable |
| AC-123 | unit | server executor, fakes | split from AC-80: cancelled queued run keeps `cancelled` |
| AC-124 | unit | server executor, fakes | split from AC-80: L=1, 3 agents; cancel agent 2 while queued → agent 3 starts right after agent 1 |
| AC-125 | integration | server it | split from AC-81: linked row `cancelled`, then completion write `done` → stays `cancelled` |
| AC-126 | unit | server service, fake repo | split from AC-16: matrices all done / mixed / none done → done / partial / failed |
| AC-127 | integration | server it | split from AC-18: boot routine on a running row → `recovered_at` = frozen boot time, `completed_at` and `elapsed_ms` null |
| AC-128 | integration | server it | split from AC-19: done (0.05), failed (null), cancelled (null), done (0.03) → 0.08; all null → null |
| AC-129 | integration | server it | split from AC-19: completed run → `completed_at − ran_at`; running and recovered → null |
| AC-130 | integration | server it | split from AC-85: delete a parent row directly → linked `agent_runs` keep existing with null link |
| AC-131 | integration | server it | split from AC-109: standalone review → deleted with findings |
| AC-132 | integration | server it | split from AC-111: pre-existing `agent_runs` row unchanged except new null columns |
| AC-133 | unit | client `lib` helper | split from AC-24: N ≤ slots → max; N > slots → makespan; one unknown → null + `partial`; all unknown → null + `unknown` |
| AC-134 | unit | client RTL Configure run | split from AC-25: one agent without duration → `durationUnknown`, no number |
| AC-135 | unit | client RTL Configure run | split from AC-25: all agents without data → `noData` |
| AC-136 | unit | client RTL Configure run + picker | split from AC-26: tooltip `runs.estimate.scope` present |
| AC-137 | unit | client RTL results | split from AC-26: header values without `≈` |
| AC-138 | unit | server grouping | split from AC-27: A~B, B~C, A≁C → {A,B},{C} |
| AC-139 | unit | server grouping | split from AC-91: Jaccard 0.49 → no match |
| AC-140 | unit | server grouping | split from AC-28: running, failed, cancelled runs never get `did_not_flag` |
| AC-141 | unit | server grouping | split from AC-29: group with one `pending` take → `pending: true`; none → `false` |
| AC-142 | unit | server grouping | split from AC-29: failed run → `failed`; cancelled run → `cancelled` |
| AC-143 | unit | server grouping | split from AC-30: severity-only, category-only and both differences → reasons |
| AC-144 | unit | server grouping | split from AC-35: group output contains only ids present in the input findings |
| AC-145 | unit | client RTL picker | split from AC-38: 3 agents → 3 checkboxes |
| AC-146 | unit | client RTL picker | split from AC-38: 2 enabled + 1 disabled → 2 checked |
| AC-147 | unit | client RTL picker | split from AC-38: disabled agent unchecked with hint |
| AC-148 | unit | client RTL picker + Configure run | split from AC-98: check disabled agent → its id in request body |
| AC-149 | unit | client RTL picker | split from AC-40: 0 and 9 checked → disabled |
| AC-150 | unit | client RTL picker | split from AC-41: Configure agents → router push `/agents` |
| AC-151 | unit | client RTL Configure run | split from AC-46: no PR → button disabled |
| AC-152 | unit | client RTL Configure run | split from AC-48: 0 and 9 checked → disabled |
| AC-153 | unit | client RTL Configure run + results | split from AC-101: failing estimates / run / history → error + Retry refetches |
| AC-154 | unit | client RTL Configure run + picker | split from AC-101: failing estimates → run button still enabled with PR and 2 agents |
| AC-155 | unit | client RTL results | split from AC-51: only `pr` → newest run shown |
| AC-156 | unit | client RTL results | split from AC-51: PR without runs → `noRun` + CTA |
| AC-157 | unit | client RTL results | split from AC-51: no `pr` → `bodySelect` + CTA |
| AC-158 | unit | client RTL results | split from AC-52: cost tooltip `costScope` |
| AC-159 | unit | client RTL results | split from AC-53: select run → URL `run` updated |
| AC-160 | unit | client RTL results | split from AC-54: missing and invalid `view` → Columns |
| AC-161 | unit | client RTL results | split from AC-54: switch view → fetch mock not called again |
| AC-162 | unit | client RTL Columns | split from AC-55: header fields for queued, done, cost unknown |
| AC-163 | unit | client RTL Columns | split from AC-55: findings list + footer count |
| AC-164 | unit | client RTL Tabs | split from AC-57: summary card fields |
| AC-165 | unit | client RTL Tabs | split from AC-57: expanded finding with and without suggestion; confidence 0.98 → "98%" |
| AC-166 | unit | client RTL results | split from AC-104: accept one finding of a 2-finding group → sibling unchanged |
| AC-167 | unit | client RTL results | split from AC-104: remount with refetched data → accepted state shown |
| AC-168 | unit | client RTL Tabs | split from AC-59: activate disabled buttons → fetch mock not called |
| AC-169 | unit | client RTL disagree block | split from AC-32: toggle on → only conflict groups |
| AC-170 | unit | client RTL results, fake timers | split from AC-62: status done → no further refetch after 3 × 4000 ms |
| AC-171 | unit | server run logger, fakes | split from AC-107: redacted event keeps `runId`, `seq`, `kind`, `t`, `data` |
| AC-172 | unit | client RTL picker | split from AC-106: the four smoke cases exist and pass in the picker test file |
| AC-173 | unit | client i18n key test | split from AC-106: no unused `prReview.runReview.*` key remains |

### Non-functional requirements verification

| NFR | Method | Conditions and fixture | Pass / fail |
|---|---|---|---|
| NFR-1 | unit (executor, fakes) + integration | AC-9, AC-75, AC-76, AC-78 cases: L ∈ {1, 4}, G ∈ {1, 3, 8}, N ∈ {1, 3, 8}, two runs on different PRs; launch route 11 requests/min (AC-7) | pass if the max in-flight counters never exceed L per run or G in total, `/review` never waits, and the 11th request gets 429 |
| NFR-2 | integration benchmark (`*.it.test.ts`, opt-in `PERF=1`) | local Postgres in Docker, mock LLM resolving immediately, seeded 8 agents × 50 findings; 50 warm-up requests, then 200 measured; grouping benchmark on 400 synthetic findings in 20 files, 100 iterations | pass if POST p95 ≤ 500 ms, GET p95 ≤ 300 ms and grouping median < 50 ms; reported with machine spec; fail otherwise |
| NFR-3 | unit (executor, fakes) | N = min(L, G) = 4, fake LLM with deferred promises released together after all 4 have started | pass if all 4 start before any resolves (true concurrency); the wall-clock ratio is not asserted, because time is not used for synchronisation |
| NFR-4 | unit | AC-37 (3 permutations), estimate helper called twice on equal input | pass if outputs are deep-equal |
| NFR-5 | unit (logger spy) | one successful and one partial run | pass if exactly 1 start line and 1 finalization line per run plus 1 queued-time line per agent are logged, and no log field contains a prompt, diff, title or `sk-` pattern |
| NFR-6 | unit (RTL, keyboard via `fireEvent` key events and focus assertions) + manual a11y pass | tab order through picker checkboxes, toggle, tabs (arrow keys), expanders, switch; disabled buttons focusable | pass if every control is reachable and operable by keyboard and each status has a text label; the manual pass (real keyboard navigation and a screen-reader spot check) is mandatory and recorded in the PR because jsdom cannot judge real tab order, focus rings or announcements |
| NFR-7 | unit | i18n key-presence check for every key named in this spec; Grep for `fan-out via p-queue` | pass if all keys exist in `client/messages/en/runs.json` / `shell.json` and the old string is gone |
| NFR-8 | integration + mcp unit | AC-8, AC-84, AC-110; existing `/review` and reviews route tests stay green | pass if all are green with no changed assertion |
| NFR-9 | manual (dependency diff) | `server/package.json` / `client/package.json` dependency sections before vs after (`package.json` is skip-worktree, so a script diff is not reliable) | pass if no runtime dependency was added |
| NFR-10 | unit (service, fake transaction) | AC-69 fixture: the fake transaction records every call inside it | pass if only parent and child inserts happen inside the transaction and the executor start happens after commit |

### Coverage checklist (the matrix above covers)

| Scenario | ACs |
|---|---|
| N=1 / N=8 | AC-1, AC-34, AC-100, AC-9 |
| L=1 / L=4 / N > L | AC-9, AC-14, AC-113, AC-100 |
| Several PRs at once | AC-75, AC-76, AC-77 |
| Cancellation (queued, running) | AC-80, AC-123, AC-124, AC-81, AC-125 |
| Agent failure, pre-work failure, crash | AC-12, AC-16, AC-126, AC-17 |
| Transaction rollback, commit-then-start | AC-68, AC-69, AC-115 |
| Idempotency (repeat, concurrent, lost response, after completion) | AC-70, AC-71, AC-73, AC-116, AC-74 |
| Historical integrity | AC-83, AC-84, AC-85, AC-130, AC-109, AC-131, AC-87, AC-111, AC-132 |
| Actual cost accounting | AC-19, AC-128, AC-86, AC-52, AC-158 |
| `/review` and MCP compatibility | AC-8, AC-114, AC-78, AC-110 |

## Inputs and provenance

| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| PR id, agent ids, `Idempotency-Key` | user (picker, Configure run) → `POST /pulls/:id/multi-agent-run` | client → server multi-agent run module | `MultiAgentRunRequest` + header | untrusted |
| URL query `pr`, `run`, `view` | browser | client | strings, validated before use | untrusted |
| Agent list (name, description, enabled, provider, model) | `agents` table via the agents API (`useAgents`, `client/src/lib/hooks/agents.ts:15`) | server agents module | existing | trusted workspace data |
| PR list | `usePulls` (`client/src/lib/hooks/core.ts:105`) | server pulls module | existing | PR title is GitHub data, so untrusted text |
| Run history (duration, cost, status, provider, model, source) | `agent_runs` | server reviews data, read through a reviews service/port | `AgentRunEstimates` | trusted, may be missing |
| Agent run status, score, cost, error, `started_at` | `agent_runs` | server reviews | `AgentColumn` | error text may hold provider messages; redacted |
| Historical agent name | `run_traces.trace.config.agent` | server reviews | `RunTrace` | trusted snapshot |
| Findings | `reviews` + `findings` | server reviews | `FindingRecord` | LLM output, untrusted |
| Groups | computed from findings + statuses | server multi-agent run module (pure) | `FindingGroup` | derived from untrusted text |
| Live events | in-memory RunBus → `GET /runs/:id/events` | server reviews + platform | `RunEvent` (`contracts/trace.ts:23-30`) | untrusted text; error messages redacted |
| Run trace | `run_traces` → `GET /runs/:id/trace` | server reviews | `RunTrace` | untrusted text |
| Finding actions | user → `POST /findings/:id/(accept\|dismiss)` | server reviews | existing | untrusted ids |
| Concurrency limits | env `MULTI_AGENT_CONCURRENCY`, `MULTI_AGENT_GLOBAL_CONCURRENCY` | server platform config | Zod-validated integers | trusted config |
| Multi-agent run record, idempotency key | `multi_agent_runs` + `agent_runs.multi_agent_run_id` | server multi-agent run module | `MultiAgentRun`, `MultiAgentRunSummary` | trusted |

Module interaction: client → server over HTTP only, through `src/lib/api.ts` and hooks. The multi-agent run module
→ reviews module through its service (in-process). MCP is not touched.

**Amendments approved by the user on 2026-12-18 (during plan review, same feature, re-approved in place):** A-1 NFR-6 keyboard verification uses RTL `fireEvent` and focus assertions instead of `userEvent` (not installed, NFR-9); A-2 AC-100 shows `singleAgent` whenever N = 1 regardless of L and G, `sequential` only when N ≥ 2 and min(L, G) = 1.

## Untrusted inputs

- **Request body, params and headers:** validated by Zod route schemas (`fastify-type-provider-zod`). `agent_ids` holds 1–8 distinct UUIDs. `Idempotency-Key` is limited to 1–128 characters of `[A-Za-z0-9_-]`. Workspace ownership of the PR, the agents and the run is checked server-side on every route; a mismatch returns `404`, so foreign ids are not revealed. The client also checks run ↔ PR ↔ repo consistency (AC-99).
- **Duplicate launches:** guarded by DB unique indexes (running run per PR; key per workspace), not only by app checks (AC-6, AC-70).
- **Spend:** the 8-agent cap, L, G and the 10/min rate limit (NFR-1).
- **Secrets in error text:** provider errors and error-kind run events pass through `redactText` before they are persisted, streamed or returned (AC-105, AC-107). Safe rendering alone is not treated as redaction.
- **LLM output** (finding title, rationale, suggestion, summary, verdict) and **GitHub text** (PR title): rendered as text or through the safe markdown path the PR findings UI already uses, never as raw HTML. This feature never puts them into a prompt. Grouping reads them only as data (tokens), never as instructions.
- **File paths in findings:** normalized for comparison only. They are never used to read or write the file system; invalid paths are not grouped (AC-89).
- **Query params:** `view` is restricted to `columns | tabs`; ids are only passed to API calls, which enforce ownership.
- **Logs:** ids, counts, statuses and durations only. No prompt, diff, finding text, raw provider errors or secrets.

## Open questions

None open. All were resolved by the user on 2026-12-18.

| Question | Decision | Covered by |
|---|---|---|
| Title-similarity threshold | Jaccard ≥ 0.5 (inclusive) | AC-91, AC-139 |
| Concurrency cap across multi-agent runs | Process-wide cap `MULTI_AGENT_GLOBAL_CONCURRENCY` (default 8, 1–32) on top of the per-run limit | AC-75–AC-79, AC-117, AC-122 |
| Scope of estimate history | Workspace-wide history of the specific agent, last 10 `done` runs with the same provider/model | AC-22, AC-95 |
| Fate of `RunReviewDropdown` | Deleted after the picker replaces it | AC-106, AC-172, AC-173 |
| Redaction scope | All review runs (standalone and multi-agent); contracts, SSE shape, status codes and MCP unchanged | Accepted limitations L1; AC-105, AC-107, AC-171 |
| Cost of failed or cancelled runs | Keep `null` + `cost_status`; accrued-cost capture deferred; intent cost excluded | Accepted limitations L2; AC-86, AC-128, AC-158 |
| Multiple API replicas | One API process in the MVP; distributed concurrency and recovery out of scope | Accepted limitations L3; A1 |
| Deleting a review of a linked run | `409 review_in_multi_agent_run`; standalone unchanged; cascades not blocked | Accepted limitations L4; AC-109, AC-131 |
