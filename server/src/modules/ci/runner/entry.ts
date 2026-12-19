/**
 * esbuild entry of `.devdigest/runner/agent-runner.mjs`: wires real Node deps into
 * `runRunner` and exits with its code. Reads only the base checkout under the cwd.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { OpenRouterProvider } from '@devdigest/reviewer-core';
import { OctokitGitHubClient } from '../../../adapters/github/octokit.js';
import { runRunner } from './main.js';

const root = process.cwd();

/** Confines every path to the checkout (the event file is the one absolute path GitHub gives). */
const inside = (p: string, allowAbs?: string) => {
  const abs = resolve(root, p);
  return abs === allowAbs || abs.startsWith(root + sep) ? abs : null;
};

async function main(): Promise<number> {
  const env = process.env;
  const eventPath = env.GITHUB_EVENT_PATH ? resolve(env.GITHUB_EVENT_PATH) : undefined;
  return runRunner({
    env,
    readFile: async (p) => {
      const abs = inside(p, eventPath);
      if (!abs) return null;
      try {
        return new Uint8Array(await readFile(abs));
      } catch {
        return null;
      }
    },
    writeFile: async (p, contents) => {
      const abs = inside(p);
      if (!abs) throw new Error(`refusing to write outside the workspace: ${p}`);
      await writeFile(abs, contents, 'utf8');
    },
    github: new OctokitGitHubClient(env.GITHUB_TOKEN ?? ''),
    llm: (provider, apiKey, opts) =>
      new OpenRouterProvider(apiKey, {
        id: provider === 'openai' ? 'openai' : 'openrouter',
        baseURL: provider === 'openai' ? 'https://api.openai.com/v1' : undefined,
        maxRetries: opts.maxRetries,
      }),
    now: () => new Date(),
    argv: process.argv.slice(2),
    nodeVersion: process.versions.node,
    log: (stream, line) => (stream === 'stderr' ? console.error(line) : console.log(line)),
  });
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`DevDigest runner crashed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  },
);
