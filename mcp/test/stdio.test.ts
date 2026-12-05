import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const BIN = resolve(__dirname, '../bin/devdigest-mcp.sh');

function runServer(env: Record<string, string>, input: object[], waitMs: number) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((done) => {
    const p = spawn(BIN, [], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => done({ stdout, stderr, code }));
    for (const m of input) p.stdin.write(JSON.stringify(m) + '\n');
    setTimeout(() => p.stdin.end(), waitMs);
  });
}

describe('stdio hygiene', () => {
  it('stdout carries only JSON-RPC frames (logs go to stderr)', async () => {
    const r = await runServer(
      { DEVDIGEST_API_URL: 'http://127.0.0.1:9' }, // nothing listens; list/call must not matter for stdout purity
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_agents', arguments: {} } },
      ],
      3000,
    );
    const lines = r.stdout.split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const l of lines) expect(JSON.parse(l).jsonrpc).toBe('2.0');
    const list = JSON.parse(lines.find((l) => JSON.parse(l).id === 2)!);
    expect(list.result.tools).toHaveLength(5);
    const call = JSON.parse(lines.find((l) => JSON.parse(l).id === 3)!);
    expect(call.result.isError).toBe(true); // api_unreachable, reported in-protocol
    expect(r.stderr).toContain('[devdigest-mcp] ready');
  }, 20_000);

  it('a bad DEVDIGEST_API_URL fails at startup: nothing on stdout, reason on stderr', async () => {
    const r = await runServer({ DEVDIGEST_API_URL: 'http://example.com:3001' }, [], 200);
    expect(r.stdout).toBe('');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('config error');
  }, 20_000);
});
