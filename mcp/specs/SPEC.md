# SPEC: @devdigest/mcp

Docs: [README](../README.md) (usage, env, diagrams) · [AGENTS.md](../AGENTS.md) (layout, commands) · [INSIGHTS.md](../INSIGHTS.md).

## Goal
A local stdio MCP server with 5 tools over the existing DevDigest Fastify API (loopback HTTP), so an MCP client can run a reviewer agent on a PR and read the result, read findings and read conventions. Principles: result not operation (one call = start, wait, findings), flat arguments, concise structured output with truncation metadata, errors that lead onward (`next`).

## Non-goals
No conventions scan tool (spends tokens); no accept/dismiss tools; no resync/index tool (mutating); no HTTP/SSE transport or auth; no real LLM calls in tests. `get_blast_radius` (added with the Blast Radius feature) reads one new read-only server route, `GET /repos/:id/pulls/:number/blast-radius`; every other tool is unchanged.

## Tool contracts
Args, defaults and annotations: README §Tools. Statuses:

| Tool | Success | Other outcomes |
|---|---|---|
| `list_agents` | `{status:'ok', agents[], total, next}` (empty list is success) | `error` |
| `run_agent_on_pr` | `done`, `still_running` | `failed`, `cancelled` (isError); `error` (isError) |
| `get_findings` | `done`, `still_running`, `failed`, `cancelled` (all OK) | `error` (isError) |
| `get_conventions` | `{status:'ok', repo, scan, filter, conventions[], pagination, truncation, next?}` | `error` (`not_scanned` when never scanned) |
| `get_blast_radius` | `{status:'ok', repo, pr, head_sha\|null, index_sha\|null, indexed_at\|null, degraded, reason\|null, stats, index_cap_hit, summary, symbols[], changed_symbols? (full), pagination, truncation, next?}` (degraded is a success with a warning) | `error` (`pr_not_found` when the PR is not in the local DB, `repo_not_found`, …) |

Result fields: `done` = `{status, repo, pr, run_id, agent{id,name}, verdict, score, created_at, outdated, summary?(full), findings[], pagination, truncation, next?}` (+ `origin`, `recovered?`, `duration_ms`, `cost_usd` from `run_agent_on_pr`; `active_run_id?` from `get_findings`). `still_running` = `{status, repo, pr, run_id, poll_after_seconds, next}` (+ `origin`, `waited_seconds`). `failed`/`cancelled` = `{status, repo, pr, run_id, error_message|null, next}`. `error` = `{status:'error', error:{code, message, retryable, next}}`. The advertised `outputSchema` is one flat object (`RunOutput`, `ListAgentsOutput`, `ConventionsOutput` in `src/core/schemas.ts`) that always includes the error variant.

## Behaviours and invariants
1. **Exact run match.** A result for run X is built only from the review with `run_id === X` and `kind === 'review'`; never a fallback to the latest. A `done` run without a matching review is `review_not_found_for_run` (retryable).
2. **Review selection.** With `run_id`: exact review; `agent` of another owner gives `run_agent_mismatch`; no review yet then the run decides: running `still_running`, failed/cancelled those statuses, absent `run_not_found`. Without `run_id`: latest by `created_at DESC, id DESC` (per agent if given); `active_run_id` when a newer run is active; no review but an active run gives `still_running`; neither gives `no_review`.
3. **Ordering.** Filter by `min_severity` first, then severity rank, `file`, `start_line`, `end_line`, `id`, then offset/limit.
4. **Start once.** `startReview` is called at most once per call and never retried. A disabled agent is refused before any paid call. An active run of the same agent is joined, of another agent is not.
5. **Single flight.** Per process, per `prId:agentId`: parallel callers share one start (one `created`, others `joined`); `createServer` owns ONE `LaunchGuard`.
6. **Ambiguous start recovery.** Snapshot of this agent's run ids before the POST; after timeout/5xx/unreadable 2xx re-list up to 2 times, 2 s apart, inside the call deadline (the first re-list always runs, the second only if time is left, the gap is clamped); a new run of this agent not in the snapshot is adopted (`recovered`, treated as joined); otherwise `start_unconfirmed` (`retryable:false`); unreadable snapshot gives `start_unconfirmed` at once. 4xx on the POST is a definite refusal (`rate_limited` / `api_error`).
7. **Deadline.** One absolute deadline, set before the start and shared by recovery and polling; sleeps and `Retry-After` clamped to the remaining time; one final check after the deadline; poll 2 s for 10 s then 5 s; up to 3 transient retries (reads only); `still_running` never cancels.
8. **Abort.** `cancelRun` only for a run this call created (not joined, not recovered, no other caller waiting on it), at most once. Abort after the result is available returns the result.
9. **No paid re-run advice.** No `next` tells the caller to re-run a paid tool on its own; terminal and ambiguous paths say to ask the user.
10. **Budget.** Output capped per `detail` (8,000 / 24,000 chars, env-tunable); every cut reported in `pagination` / `truncation`; a page has at least one item while `offset < total`; `next_offset` strictly increases; oversize first item becomes a minimal projection and is still returned.
11. **Reads only.** `get_findings` makes no POST/PUT/DELETE; `get_conventions` never scans; `list_agents` is a pure read.
12. **Runtime validation.** Every API response is parsed by `src/api/schemas.ts`; a mismatch is `api_contract_mismatch`. `DEVDIGEST_API_URL` must be loopback `http:`; no `Origin` header is sent. stdout carries only JSON-RPC.
13. **Blast radius is a pure read.** `get_blast_radius` makes only `GET /repos` and `GET /repos/:id/pulls/:number/blast-radius` (never `listPulls`, never a POST). Degraded is `status:'ok'` + `degraded:true` + `reason` + `next`; an empty `symbols` means "no callers" only when `degraded:false`. The server's numbers (`stats`, `callers_total`) are printed as is; `index_cap_hit` (indexer cap) and `truncation` (response budget) are distinct.

## Acceptance criteria (test file under `mcp/test/`)
| # | Criterion | Test file |
|---|---|---|
| 1 | Exact endpoints/methods, no Origin, runtime validation, error mapping, no hidden retry | `api-client.test.ts` |
| 2 | Loopback-only URL, env bounds, defaults | `config.test.ts` |
| 3 | Repo/PR/agent resolution (id wins, unique name, ambiguous, not found) | `resolvers.test.ts` |
| 4 | Error mapping, `next` present, no unconditional re-run, `retryable` rules | `errors.test.ts` |
| 5 | Review selection, exact run_id, ordering, filter before paging, outdated, oversize | `findings-view.test.ts` |
| 6 | Budget/pagination invariants and paging-loop termination | `budget.test.ts` |
| 7 | `get_findings` statuses, exactness, mismatch, `active_run_id`, read-only | `findings-tool.test.ts` |
| 8 | `list_agents`, `get_conventions` (filters, evidence type, `not_scanned`, paging) | `tools-simple.test.ts` |
| 8b | `get_blast_radius`: server numbers, provenance, all five degraded reasons (never "no callers"), `pr_not_found`, `symbol` filter, index cap vs response budget, read-only (no `listPulls`) | `blast-tool.test.ts` |
| 9 | `run_agent_on_pr`: happy paths, join, disabled agent, outcomes, deadline, 429, transient retries | `run-agent.test.ts` |
| 10 | Concurrency (1 start for same key, 2 for different agents) | `run-agent.test.ts`, `server.mcp.test.ts` |
| 11 | Abort rules (created / joined / during start / after done / shared waiter) | `run-agent.test.ts` |
| 12 | Ambiguous start: `start_unconfirmed`, recovered, other agent ignored, no stale confirmation | `run-agent.test.ts` |
| 13 | 5 tools, flat schemas, annotations, `structuredContent` validates against `outputSchema` for every status, default wait < 60 s | `server.mcp.test.ts` |
| 14 | stdout hygiene, startup failure on bad URL | `stdio.test.ts` |

Fake API for all tests: `test/support/fake-api.ts`; context helper: `test/support/ctx.ts`.
