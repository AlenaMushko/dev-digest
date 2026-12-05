# Insights

Lessons learned in this package: traps, non-obvious behaviour, approaches that
failed and why. Read before changing non-trivial code here. Maintained by the
`engineering-insights` skill (`.claude/skills/engineering-insights/SKILL.md`).
Append-only: newest at the bottom of each section. Corrections go in as
`> **Superseded YYYY-MM-DD:** …`, never as deletions.

Entry format (Session Notes and Open Questions are `- YYYY-MM-DD — …` one-liners):

```
### YYYY-MM-DD — short imperative title
**Insight:** symptom + root cause — what is non-obvious
**Rule:** ALWAYS/NEVER <action> — because <reason>
**Evidence:** path/to/file.ts → symbolName() | test name | command
```

Only add an entry if it is non-obvious from reading the code, specific, and
actionable cold.

---

## What Works

## What Doesn't Work

### 2026-12-04 — Recovery after an ambiguous POST must share the call deadline
**Insight:** `recover()` re-listed runs with a fixed 2 s gap and a 15 s request cap, outside the wait deadline, so a call could overrun its `max_wait` by the recovery time; the plan said "inside the deadline" but the deadline was only computed after the launch.
**Rule:** ALWAYS compute ONE absolute deadline before the first side-effecting step and pass it to every later retry, recovery and poll (the first check always runs, later ones and sleeps are clamped to the time left) — because a phase with its own timer silently adds to the wall time the client is willing to wait.
**Evidence:** `mcp/src/core/launch.ts` → `recover()`; `mcp/test/run-agent.test.ts` → "recovery stays inside the call deadline"

## Codebase Patterns

### 2026-12-04 — Do not reuse toToolError for a failed startReview
**Insight:** `toToolError` marks 429 and 5xx as `retryable:true` ("retry the read-only call"). For the paid POST that is wrong: a 5xx/timeout is ambiguous (the run may exist) and a 429/4xx means nothing started but a re-run still costs tokens. 4xx = definite refusal, 5xx / unreachable / unreadable 2xx = ambiguous.
**Rule:** ALWAYS map `startReview` failures inside `launch.ts` (refused → `retryable:false`; ambiguous → recover via run-list snapshot, else `start_unconfirmed`) — because `toToolError` is written for read-only calls and would invite a paid retry.
**Evidence:** `src/core/launch.ts` → `startRefused()`, `isAmbiguousStartFailure()` | `test/run-agent.test.ts` "startReview failures are never retryable"

### 2026-12-04 — The single-flight guard only works if all calls share one LaunchGuard
**Insight:** Concurrency tests that built a fresh context (and so a fresh `LaunchGuard`) per call saw 2 `startReview` calls: the guard is per-instance, in-process state, not global.
**Rule:** ALWAYS create exactly one `LaunchGuard` per server process (Stage 3 `createServer`) and pass it to every tool call; in tests share it explicitly — because separate guards silently disable the double-spend protection.
**Evidence:** `src/core/launch.ts` → `LaunchGuard` | `test/run-agent.test.ts` "2 parallel calls, same PR + agent"

### 2026-12-04 — startReview must not receive the abort signal
**Insight:** If the client aborts while the paid POST is in flight, the run may already exist; passing the signal to the POST would drop the response and leak a run that nobody cancels or reports.
**Rule:** ALWAYS let the POST finish, then apply the cancel rule (created by this call, not recovered, no other waiter) — because a lost response means an orphaned paid run.
**Evidence:** `src/core/launch.ts` → `doLaunch` (no signal on `startReview`) | `src/tools/run-agent.ts` → `abortedResult`

### 2026-12-05 — Repo is `repo` XOR `repo_id`: two optional flat args, exactness enforced in the handler
**Insight:** People copy the repo id from the DevDigest URL, but `repo` only accepted `owner/name`. The user chose two separate params (over my one-param-two-formats proposal) so each is self-describing. Flat schemas cannot express "exactly one", so both are optional in `tools/list` and `resolveRepoRef` rejects both/neither with `invalid_argument`; blanks count as unset; an id passed as `repo` gets a hint to use `repo_id`.
**Rule:** ALWAYS resolve the repository through `resolveRepoRef` in every tool that takes one, and keep both descriptions pointing at each other — because the schema alone cannot enforce XOR and the Inspector no longer marks `repo` as required.
**Evidence:** `src/core/resolvers.ts` → `resolveRepoRef` | `src/core/schemas.ts` → `RepoArgs` | tests `resolveRepoRef (repo XOR repo_id)`, `test/server.mcp.test.ts` "repo XOR repo_id"

### 2026-12-05 — get_blast_radius stays read-only by never calling listPulls; two kinds of truncation
**Insight:** `resolvePr` goes through `GET /repos/:id/pulls` (GitHub sync), so a tool built on it cannot honestly set `readOnlyHint:true`; the tool uses `GET /repos` + `GET /repos/:id/pulls/:number/blast-radius` (404 → `pr_not_found`). The indexer's per-symbol caller cap (`truncated`/`callers_total` → `index_cap_hit`) is distinct from this server's response budget (`truncation`).
**Rule:** ALWAYS assert in tests that read-only tools never log `listPulls`, and report the index cap and the response-budget cut separately — because callers must know whether "more" exists in the index or only in the output.
**Evidence:** `tools/blast-radius.ts` | test `blast-tool.test.ts` "only GET … never listPulls", "index cap vs response budget"

## Tool & Library Notes

### 2026-12-04 — Claude Code's MCP tool timeout is a hard wall clock; progress does not extend it
**Insight:** With `MCP_TOOL_TIMEOUT=5000`, a tool that sent a progress notification every second was cut off at 5 s ("tool timed out after 5s") although progress arrived. On timeout the handler's `extra.signal` is aborted, exactly as on a user cancel, so a handler cannot tell the two apart. With the variable unset a 70 s call with progress completed normally.
**Rule:** NEVER design a long-running tool to stay alive by sending progress, and ALWAYS bound the wait below the configured timeout — because the abort a timeout causes looks like a user cancel, and acting on it (e.g. cancelling a paid run) discards work.
**Evidence:** throwaway echo server run through `claude -p --mcp-config` (2026-12-04, Claude Code 2.1.311, SDK 1.32.2); binary string "Hard wall-clock limit per call; progress notifications do not extend it"

### 2026-12-04 — SDK client rejects error results whose structuredContent breaks the outputSchema
**Insight:** In `@modelcontextprotocol/sdk` 1.32.2 the server skips output validation for `isError` results, but `Client.callTool` still validates a present `structuredContent` against the tool's `outputSchema` and throws `-32602`. A tool whose advertised schema lacks the error shape therefore throws on the client side for its own error results, while an error result without `structuredContent` passes.
**Rule:** ALWAYS include the error variant (`status:'error'` + `error{}`) in the single advertised `outputSchema` object — because error results carry `structuredContent` and strict clients validate it.
**Evidence:** in-memory `InMemoryTransport` spike: `shape` tool mode `error_invalid` → client throws, `error_missing` → ok; `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js` line ~247 (`if (result.isError)`)

### 2026-12-04 — Default max_wait must sit below the weakest client's request timeout (60 s), not 300 s
**Insight:** The MCP SDK client's `DEFAULT_REQUEST_TIMEOUT_MSEC` is 60000 and progress only resets it if the caller opts in; a client timeout aborts `extra.signal` like a user cancel, so a 300 s default wait would make such a client cancel the paid run this call created. Claude Code's own default was not confirmed (a 70 s call passed with the variable unset).
**Rule:** ALWAYS keep `config.wait.defaultSeconds` < 60 (now 45, env `DEVDIGEST_DEFAULT_WAIT_SECONDS`) and let callers raise it via `max_wait_seconds` — because `still_running` + `get_findings` is cheap, a cancelled paid run is not.
**Evidence:** `src/config.ts` → `wait.defaultSeconds` | `test/server.mcp.test.ts` "default wait stays below the 60 s default client timeout" | `node_modules/@modelcontextprotocol/sdk/dist/esm/shared/protocol.js:8`

### 2026-12-04 — Loopback-only URL needs `redirect: 'error'` on fetch
**Insight:** Validating the base URL at startup does not stop a 3xx from the API sending Node's fetch (default `redirect: 'follow'`) to another host.
**Rule:** ALWAYS pass `redirect: 'error'` for an adapter that is pinned to one validated origin — because the startup check only covers the first hop.
**Evidence:** `mcp/src/api/client.ts` → `init`

### 2026-12-05 — `z.union([x, z.null()])` and `.nullable()` both become `type: [..., "null"]`; `z.lazy` forces `anyOf`
**Insight:** The SDK's zod-to-json-schema squashes a union of check-free primitives into a `type` array, so `z.union([z.string(), z.null()])` does NOT fix the Inspector's "type is an array" portability warning (only `z.number().int()` happened to yield `anyOf`, because checks block the squash). Wrapping the branch in `z.lazy(() => schema)` yields `anyOf: [{type:X},{type:"null"}]` with identical runtime/type behaviour.
**Rule:** ALWAYS use `nullableAnyOf()` from `src/core/schemas.ts` for nullable fields in advertised output schemas — because plain `.nullable()` is advertised as a type array that single-`type` clients (Gemini/OpenAPI subset) may reject; keep `.optional()` as a separate, explicit choice.
**Evidence:** `src/core/schemas.ts` → `nullableAnyOf` | test `test/output-schema-portability.test.ts` "tools/list has no `type: [...]` arrays"

## Recurring Errors & Fixes

### 2026-12-05 — Inspector sends "" for cleared optional string args; `!== undefined` treats it as a value
**Insight:** In the Inspector form, an optional field that was filled and then cleared arrives as `""`. `get_findings` checked `args.run_id !== undefined`, so `""` became a run lookup: `run_not_found` with a message `Run  does not exist` (double space), while the same call without the agent worked.
**Rule:** ALWAYS normalise optional string args with `blankToUndefined` (trim, empty → unset) in the handler before using them — because form-based clients send blanks, and the advertised schema must stay a plain `string` (no input-schema change).
**Evidence:** `mcp/src/tools/findings.ts` → `blankToUndefined` | test `test/findings-tool.test.ts` "blank run_id / agent … mean not set"

## Session Notes

## Open Questions
