import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => ({
  reset: vi.fn(async (_args: string[]) => ''),
  fetch: vi.fn(async (..._a: unknown[]) => ({})),
  revparse: vi.fn(async (_args: string[]) => 'abc123\n'),
  remote: vi.fn(async (_args: string[]) => 'https://github.com/acme/widgets.git'),
}));

vi.mock('simple-git', () => {
  const instance: Record<string, unknown> = { ...fake };
  instance.env = () => instance;
  return { simpleGit: () => instance };
});

import { SimpleGitClient } from '../src/adapters/git/simple-git.js';

describe('SimpleGitClient.sync', () => {
  beforeEach(() => vi.clearAllMocks());

  it("AC-39 resets the working tree with ['--hard', 'origin/<branch>'] after fetching", async () => {
    const client = new SimpleGitClient('/tmp/dd-clones-ac39');
    const out = await client.sync({ owner: 'acme', name: 'widgets' }, 'release');
    expect(fake.reset).toHaveBeenCalledTimes(1);
    expect(fake.reset).toHaveBeenCalledWith(['--hard', 'origin/release']);
    expect(fake.fetch.mock.invocationCallOrder[0]).toBeLessThan(fake.reset.mock.invocationCallOrder[0]!);
    expect(out).toEqual({ head: 'abc123' });
  });
});
