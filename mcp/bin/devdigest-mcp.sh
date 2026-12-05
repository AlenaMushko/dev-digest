#!/usr/bin/env bash
# Launches the stdio MCP server. stdout is the JSON-RPC channel: print NOTHING to it here.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ ! -x "$DIR/node_modules/.bin/tsx" ]; then
  echo "[devdigest-mcp] dependencies missing: run 'cd mcp && npm ci'" >&2
  exit 1
fi
exec "$DIR/node_modules/.bin/tsx" "$DIR/src/index.ts"
