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

## Codebase Patterns

## Tool & Library Notes

### 2026-12-04 — Claude Code's MCP tool timeout is a hard wall clock; progress does not extend it
**Insight:** With `MCP_TOOL_TIMEOUT=5000`, a tool that sent a progress notification every second was cut off at 5 s ("tool timed out after 5s") although progress arrived. On timeout the handler's `extra.signal` is aborted, exactly as on a user cancel, so a handler cannot tell the two apart. With the variable unset a 70 s call with progress completed normally.
**Rule:** NEVER design a long-running tool to stay alive by sending progress, and ALWAYS bound the wait below the configured timeout — because the abort a timeout causes looks like a user cancel, and acting on it (e.g. cancelling a paid run) discards work.
**Evidence:** throwaway echo server run through `claude -p --mcp-config` (2026-12-04, Claude Code 2.1.311, SDK 1.32.2); binary string "Hard wall-clock limit per call; progress notifications do not extend it"

### 2026-12-04 — SDK client rejects error results whose structuredContent breaks the outputSchema
**Insight:** In `@modelcontextprotocol/sdk` 1.32.2 the server skips output validation for `isError` results, but `Client.callTool` still validates a present `structuredContent` against the tool's `outputSchema` and throws `-32602`. A tool whose advertised schema lacks the error shape therefore throws on the client side for its own error results, while an error result without `structuredContent` passes.
**Rule:** ALWAYS include the error variant (`status:'error'` + `error{}`) in the single advertised `outputSchema` object — because error results carry `structuredContent` and strict clients validate it.
**Evidence:** in-memory `InMemoryTransport` spike: `shape` tool mode `error_invalid` → client throws, `error_missing` → ok; `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js` line ~247 (`if (result.isError)`)

## Recurring Errors & Fixes

## Session Notes

## Open Questions
