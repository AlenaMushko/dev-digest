# @devdigest/mcp

Local stdio MCP server over the DevDigest API (loopback HTTP). **Work in progress — Stage 0 scaffold:**
config + API client only; tools, server wiring and `.mcp.json` come in later stages.

## Run (once implemented)
Needs the stack from `./scripts/dev.sh` (API on :3001). Commands: see [AGENTS.md](AGENTS.md).

## Environment
| Var | Default | Meaning |
|---|---|---|
| `DEVDIGEST_API_URL` | `http://127.0.0.1:3001` | API origin; must be `http:` on localhost / 127.0.0.1 / ::1, no credentials or path |
| `DEVDIGEST_MAX_WAIT_SECONDS` | `900` | upper bound for `run_agent_on_pr` waiting |
| `DEVDIGEST_BUDGET_CONCISE_CHARS` / `DEVDIGEST_BUDGET_FULL_CHARS` | `8000` / `24000` | per-response output budget |

## Context cost
Target: tool definitions + server instructions <= ~2,000 tokens. Measured with `/context` in Claude Code.

| Moment | MCP tools row | Total | Notes |
|---|---|---|---|
| Baseline (before connecting `devdigest`) | _not recorded: the `/context` output was not included in the hand-off_ | | paste it here |
| After connect (Stage 3) | _pending_ | | delta = after − baseline |
