#!/usr/bin/env node
/** stdio entry. stdout carries ONLY JSON-RPC frames; everything else goes to stderr. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createHttpApi } from './api/client.js';
import { ConfigError, loadConfig } from './config.js';
import { createServer } from './server.js';

const log = (line: string) => process.stderr.write(`[devdigest-mcp] ${line}\n`);

// Any stray console.log (ours or a dependency's) would corrupt the protocol stream.
console.log = console.info = console.debug = (...a: unknown[]) => log(a.map(String).join(' '));

async function main(): Promise<void> {
  const config = loadConfig();
  const api = createHttpApi({ baseUrl: config.apiUrl, requestTimeoutMs: config.requestTimeoutMs });
  const server = createServer({ api, config, log });
  await server.connect(new StdioServerTransport());
  log(`ready, API ${config.apiUrl}`);
}

main().catch((e) => {
  log(e instanceof ConfigError ? `config error: ${e.message}` : `fatal: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
