# mcp (@devdigest/mcp) — agent map
Inherits the root `AGENTS.md`; only MCP-specific rules here.

## Commands (npm, not pnpm; run inside `mcp/`)
- `npm test` · `npm run typecheck` (`build` is the same type-check, no JS output)
- Needs the API (`./scripts/dev.sh`, :3001) only for the manual smoke, never for tests.

## Layout
- `src/config.ts` — env → `Config` (loopback-only `DEVDIGEST_API_URL`, wait limits, output budgets)
- `src/api/` — `DevDigestApi` port (`types.ts`), HTTP adapter (`client.ts`), minimal runtime schemas (`schemas.ts`), errors
- `src/core/` — tool building blocks, no I/O except through the `DevDigestApi` port: `schemas.ts` (shared Zod args/results, `DEFAULTS`), `errors.ts` (`ToolError`, `ok`/`fail`, `toToolError`), `resolvers.ts` (repo/PR/agent), `budget.ts` (caps + `fitPage`), `findings-view.ts` (review selection + projection), `launch.ts` (single-flight start/join + ambiguous-POST recovery), `wait.ts` (deadline polling), `clock.ts`, `run-results.ts` (per-status results)
- `src/tools/` — one file per tool (`ToolDef`: flat args, `outputSchema`, annotations, handler); wired to the SDK in `server.ts` (`createServer`: ONE `LaunchGuard` per process); `src/index.ts` = stdio entry, `bin/devdigest-mcp.sh` = launcher used by `/.mcp.json`
- `test/` — vitest; fakes / `fetch` stubs only, never a real LLM

## Conventions
- stdio server: **stdout carries only JSON-RPC**; log to stderr.
- Talks to the Fastify API over loopback HTTP; no runtime import from `server/`.
  `@devdigest/shared` is **type-only** (drift signal in `src/api/types.ts`).
- Every API response is parsed with `src/api/schemas.ts`; a mismatch is `ApiContractError`.
- Never retry `startReview` (paid write). Error "next" text never says to re-run a paid tool on its own.

## Do not touch
- `server/**` and both `vendor/shared` copies from here (no API / contract changes in this package's tasks).

## Read when
- Design / decisions → `~/.claude/plans/devdigest-mcp-plan.md` (outside the repo), behaviours and acceptance criteria in `specs/SPEC.md`
- Before finishing → append new lessons to `INSIGHTS.md` (append-only)
