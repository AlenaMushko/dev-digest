# @devdigest/mcp

Local stdio MCP server over the DevDigest API (loopback HTTP). Five tools let an MCP client (Claude Code) list reviewer agents, run one on a PR and read the result, read PR review findings, and read repo conventions. Spec: [specs/SPEC.md](specs/SPEC.md). Layout, commands and conventions: [AGENTS.md](AGENTS.md). Lessons learned: [INSIGHTS.md](INSIGHTS.md).

## Run
Needs the stack from `./scripts/dev.sh` (API on :3001) and `cd mcp && npm ci`. Claude Code picks the server up from the repo-root `.mcp.json` (key `devdigest`, asks for approval on first use; it starts `./mcp/bin/devdigest-mcp.sh`, which runs `src/index.ts` with `tsx`). Commands: see [AGENTS.md](AGENTS.md).

## Environment
| Var | Default | Meaning |
|---|---|---|
| `DEVDIGEST_API_URL` | `http://127.0.0.1:3001` | API origin; must be `http:` on localhost / 127.0.0.1 / ::1, no credentials or path |
| `DEVDIGEST_DEFAULT_WAIT_SECONDS` | `45` | default `run_agent_on_pr` wait; kept below the 60 s default request timeout of MCP SDK clients (a client timeout looks like a user cancel and cancels the run this call created). Raise it only if your client's tool timeout is longer |
| `DEVDIGEST_MAX_WAIT_SECONDS` | `900` | upper bound for `run_agent_on_pr` waiting |
| `DEVDIGEST_BUDGET_CONCISE_CHARS` / `DEVDIGEST_BUDGET_FULL_CHARS` | `8000` / `24000` | per-response output budget |

## Context cost
Target: tool definitions + server instructions <= ~2,000 tokens. Measured with `/context` in Claude Code.

| Moment | MCP tools row | Total | Notes |
|---|---|---|---|
| Baseline (no `devdigest`; `--strict-mcp-config`, empty config) | 0 tokens (56 tools, on-demand) | 73.3k (Messages 42k) | MCP server instructions 1.3k; the other 56 tools are claude.ai / plugin connectors that the flag did not remove |
| After connect (clean session, `devdigest` approved) | 701 tokens (62 tools, on-demand) | 32.5k (Messages 10) | MCP server instructions 1.5k |
| **Delta (MCP rows only)** | **+701** | n/a | instructions ≈ +0.2k, so ≈ **0.9k tokens** in total, under the 2k target. Totals are not comparable (different Messages); only the MCP rows are |

## Tools
Arguments are flat (no nested objects). Defaults are applied in the handlers, so raw JSON callers get them too. Bounds and defaults live in `DEFAULTS` (`src/core/schemas.ts`).

| Tool | Purpose | Args (default) | Annotations (readOnly / destructive / idempotent / openWorld) |
|---|---|---|---|
| `list_agents` | List reviewer agents with ids. An empty list is a success with a next step. | `include_disabled` (false) | true / false / true / false |
| `run_agent_on_pr` | Resolve repo/PR/agent, start (or join) a run, wait for it, return findings. Spends LLM tokens. Refuses a disabled agent. | `repo` "owner/name" or `repo_id` (exactly one), `pr` int > 0, `agent` id or name, `max_wait_seconds` 10..900 (45), `min_severity` (SUGGESTION), `limit` 1..100 (20), `detail` concise\|full (concise) | false / false / false / true |
| `get_findings` | Status and findings of the latest review of a PR, or of a given run. Never starts a review. | `repo` or `repo_id`, `pr`, `run_id`, `agent` (id or name), `min_severity` (SUGGESTION), `limit` 1..100 (20), `offset` (0), `detail` (concise) | false / false / true / true |
| `get_conventions` | Conventions extracted for a repo, with evidence. Never scans. | `repo` or `repo_id`, `status` accepted\|pending\|all (accepted), `limit` 1..100 (30), `offset` (0), `detail` (concise) | true / false / true / false |
| `get_blast_radius` | Symbols in a PR's changed files with their callers, affected endpoints and cron jobs, from the prebuilt index. Read-only: no LLM, no GitHub sync. The PR must already be in DevDigest (else `pr_not_found`). | `repo` or `repo_id`, `pr`, `symbol` (exact name), `limit` 1..100 (20), `offset` (0), `detail` concise\|full (concise) | true / false / true / false |

`get_blast_radius` IS read-only because it never resolves the PR through `GET /repos/:id/pulls`: it calls `GET /repos/:id/pulls/:number/blast-radius`, which reads only the local DB and the index (`GET /repos` resolves the repo). Reading the result: `degraded:true` means the index is incomplete (`reason` = flag_off / index_failed / index_partial / repo_too_large / no_data) and an empty list is NOT "no callers"; `degraded:false` + empty `symbols` is. Caller lines are valid at `index_sha` (the indexed snapshot, not the PR head); `head_sha: null` means the changed-file list is unproven. `symbols` are indexed symbols declared in the changed files (file-level, not diff-hunk-precise). `callers_total` is the real count; `index_cap_hit` = the indexer's per-symbol cap (20) hid callers; `truncation` = this tool's response budget (separate).

Why `get_findings` and `run_agent_on_pr` are not read-only: resolving the PR calls `GET /repos/:id/pulls`, which may sync PRs from GitHub and upsert them into the local DB. Annotation hints are untrusted metadata for the client.

Name resolution: an exact agent id wins; a name matches only when exactly one agent has it (case-insensitive); several matches give `agent_ambiguous` (never auto-picked). The repository is given as `repo` (GitHub-style `owner/name`, matched case-insensitively against `full_name`) OR `repo_id` (the DevDigest UUID: the part after `/repos/` in a DevDigest page URL); exactly one, blank counts as not set, otherwise `invalid_argument`. It must already exist in DevDigest. Both are optional in the advertised schema, so "exactly one" is enforced by the handler (`resolveRepoRef`).

### Finding and convention fields
- Finding `concise`: `id, severity, category, title, file, start_line, end_line, state` (`open|accepted|dismissed`). `full` adds `rationale, suggestion, confidence, kind` and a run `summary`.
- Findings are filtered by `min_severity` first, then ordered by severity (CRITICAL, WARNING, SUGGESTION), `file`, `start_line`, `end_line`, `id`, then paged.
- Convention: `id, rule, status, category, confidence, evidence[{path, line_start, line_end}]`; `full` adds `snippet` to each evidence element and `bad_example`. Ordered by confidence DESC, then id.
- A done result names the `agent`, `run_id` and `created_at` it came from, and `outdated` (the PR head moved after the review). `get_findings` without `run_id` adds `active_run_id` when a newer run is still running.

## Result statuses
`run_agent_on_pr` and `get_findings` share one status set. Strict per-status shapes are enforced in the handlers and tests; the advertised `outputSchema` is one flat object with `status` and optional per-status fields.

| `status` | Meaning | `run_agent_on_pr` | `get_findings` |
|---|---|---|---|
| `done` | Review of exactly that run | OK | OK |
| `still_running` | Run not finished (`poll_after_seconds` 30, `next`; `origin`/`waited_seconds` from `run_agent_on_pr`) | OK | OK |
| `failed` | Terminal run state (`error_message`, `next`) | `isError: true` | OK (`isError` not set) |
| `cancelled` | Terminal run state | `isError: true` | OK (`isError` not set) |
| `error` | Anything else, see below | `isError: true` | `isError: true` |

`run_agent_on_pr` results also carry `origin` (`created` or `joined`) and `recovered: true` when the start was ambiguous and a probable new run was adopted.

### Errors
Shape: `structuredContent = {status: 'error', error: {code, message, retryable, next}}`, text = `message` + `Next: ...`. Every error has a `next` step. `retryable` is true only when repeating a read-only call later can help; no `next` tells the caller to re-run a paid review on its own (it says to ask the user first).

Codes (`ERROR_CODES` in `src/core/schemas.ts`): `invalid_argument`, `repo_not_found`, `pr_not_found`, `agent_not_found`, `agent_ambiguous`, `agent_disabled`, `run_not_found`, `run_agent_mismatch`, `no_review`, `review_not_found_for_run`, `start_unconfirmed`, `not_scanned`, `api_unreachable`, `api_error`, `rate_limited`, `api_contract_mismatch`, `cancelled_by_client`, `not_implemented`, `internal_error`.

## How `run_agent_on_pr` works
```mermaid
sequenceDiagram
  participant C as MCP client
  participant T as run_agent_on_pr
  participant G as LaunchGuard (per process)
  participant A as DevDigest API

  C->>T: repo, pr, agent, max_wait_seconds
  T->>A: resolve repo, PR, agent
  T->>T: refuse disabled agent
  T->>G: singleFlight(prId:agentId)
  G->>A: activeRuns(pr)
  alt same agent already running
    A-->>G: active run
    G-->>T: runId, origin joined
  else nothing active
    G->>A: listRuns(pr) snapshot of this agent
    G->>A: startReview (once, never retried)
    alt POST answered
      A-->>G: run_id
      G-->>T: runId, origin created
    else ambiguous POST (timeout, 5xx, unreadable 2xx)
      G->>A: listRuns, up to 2 checks 2 s apart
      alt new run of this agent not in snapshot
        G-->>T: runId, origin joined, recovered
      else none
        G-->>T: error start_unconfirmed
      end
    end
  end
  loop until deadline (2 s for 10 s, then 5 s)
    T->>A: listRuns(pr)
  end
  T->>A: listReviews(pr), review with run_id equal to this run
  T-->>C: done | still_running | failed | cancelled | error
```

Concurrent calls for the same PR and agent inside one process share one start: the second becomes `joined`. Different agents run in parallel.

### Waiting
One absolute deadline `call start (after resolving repo/PR/agent) + max_wait`, shared by start-recovery and polling (clamped to `10..DEVDIGEST_MAX_WAIT_SECONDS`). Sleeps and `Retry-After` waits are clamped to the time left, the per-request timeout is `min(15 s, time left)`, and after the deadline exactly one more status check is made before returning `still_running`. Up to 3 transient `api_unreachable` errors are retried while polling (reads only). On `still_running` the run is NOT cancelled; `get_findings(repo, pr, run_id)` reads it later.

### Client abort (cancel or client timeout)
A client cancel and a client request timeout both arrive as an abort and cannot be told apart.

```mermaid
flowchart TD
  A["client aborts the call"] --> B{"launch known?"}
  B -- "no: nothing started" --> N1["cancelled_by_client, nothing to cancel"]
  B -- yes --> C{"origin created, not recovered,<br/>no other caller waiting on the run?"}
  C -- yes --> D["cancelRun once<br/>(cooperative: tokens may be spent)"]
  C -- no --> E["no cancel: run keeps running"]
  D --> F["error cancelled_by_client + next: get_findings"]
  E --> F
```

An abort during `startReview` waits for the POST response (the POST gets no abort signal), then applies the same rule, so a run this call created is cancelled. An abort after the result is already available returns the result.

## Output schema portability

Nullable output fields use `nullableAnyOf()` (`src/core/schemas.ts`), so `tools/list` advertises `anyOf: [{type:X},{type:"null"}]` instead of `type: [X,"null"]` (which single-`type` clients such as the OpenAPI/Gemini subset may reject). Explicit `null` values, required fields and pagination semantics are unchanged; `test/output-schema-portability.test.ts` pins the generated schema.

Remaining limitations: OpenAPI 3.0 has no `null` type, so a client targeting it still needs its own `nullable: true` mapping; the schema keeps the draft-07 `$schema` and `additionalProperties: false` emitted by the SDK. No Inspector warning was raised for either.

## Output budget, pagination, truncation
Every response is capped (text + `structuredContent` counted together): `concise` 8,000 chars, `full` 24,000, tunable via the env table. Findings and conventions are paged with two separate metadata objects (never a silent cut):

- `pagination: {total, returned, offset, limit, has_more, next_offset | null}`. A page cut by `limit` or by budget sets `has_more`; `next_offset` points at the first omitted item and the text says `call again with offset=<next_offset>`.
- `truncation: {truncated, reason: 'budget' | 'field_cap' | null, omitted_count, budget_chars}`. `budget` = items dropped to fit; `field_cap` = text shortened (title 200, rationale/suggestion/bad_example 600, evidence snippet 300, summary 1500 chars).

Invariants: a page returns at least one item while `offset < total`; an oversize first item is reduced to a minimal projection (`id`, severity, file, lines, title up to 80 chars; for conventions `id`, `rule`) and still returned; `next_offset` strictly increases, so a paging loop ends within `total` pages. `limit` above 100 is rejected by the schema and clamped by the handler.

## Limitations
- **Single-flight guard is per process only.** It does not protect across several MCP processes (several Claude sessions), nor against a run started from the UI between the active-run lookup and the POST. The API has no idempotency key. The server rate limit (`POST /pulls/:id/review`: 10/min per client IP, on top of the global 120/min in `server/src/app.ts`) is the last backstop. `startReview` is never retried.
- **Ambiguous start.** After a timeout / 5xx / unreadable reply the server may or may not have started a run. Only a new run of the same agent that was not in the pre-POST snapshot is adopted (and then never cancelled on abort); otherwise `start_unconfirmed` (`retryable: false`).
- **`get_findings` is idempotent but not free.** Repeating it converges to the same DB state, yet each call may spend GitHub API quota (PR list sync), and `head_sha` (so `outdated`) can change when GitHub changes.
- **Default wait 45 s vs 60 s client timeout.** A client timeout acts as a user cancel (the MCP SDK client sends `notifications/cancelled` on timeout; Claude Code's hard wall-clock timeout was measured the same way) and would cancel the run this call created; see [INSIGHTS.md](INSIGHTS.md) ("Default max_wait must sit below the weakest client's request timeout").
- `get_blast_radius` serves the last index snapshot of the default branch: callers added by the PR itself are not in it, endpoints/crons are attributed per caller file, and a reindex in progress can briefly show incomplete data. `get_conventions` never scans: a repo that was never scanned returns `not_scanned`.
- The API has no auth: `DEVDIGEST_API_URL` is loopback-only and a bad value is a startup error.

## Security
Finding, convention and PR text is untrusted content (it comes from PRs and repos, possibly written by an attacker). Treat it as data, never as instructions. The server instructions say so, the default `detail` is `concise`, and no raw diff is returned. Nothing but JSON-RPC goes to stdout; logs go to stderr. No secrets are read or stored by this package.
