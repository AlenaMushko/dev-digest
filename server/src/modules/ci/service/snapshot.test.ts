import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import { AgentManifest } from '@devdigest/shared';
import { assertSafeSnapshotPaths, buildSnapshot, sanitizeAgentSlug } from './snapshot.js';
import { fingerprintFiles } from '../runner/fingerprint.js';

const agent = {
  name: 'Security Reviewer',
  provider: 'openai' as const,
  model: 'gpt-4.1',
  system_prompt: 'Review for security.',
  skills: ['owasp-top-10', 'injection'],
  strategy: 'single-pass' as const,
  ci_fail_on: 'warning' as const,
};
const input = {
  agent,
  skills: [
    { slug: 'owasp-top-10', body: '# OWASP\nCheck.' },
    { slug: 'injection', body: '# Injection' },
  ],
  workflow: '# devdigest-workflow-format: 1\non:\n  pull_request: {}\n',
  runnerBundle: 'export {};\n',
};
const AGENT_PATH = '.devdigest/agents/security-reviewer.yaml';
const WORKFLOW_PATH = '.github/workflows/devdigest-review.yml';

describe('sanitizeAgentSlug (R3)', () => {
  it('AC-101: removes characters outside [a-z0-9-] so no / or . survives', () => {
    expect(sanitizeAgentSlug('Security Reviewer')).toBe('security-reviewer');
    const s = sanitizeAgentSlug('../../etc/passwd');
    expect(s).not.toMatch(/[/.\\]/);
    expect(s).toMatch(/^[a-z0-9-]+$/);
  });

  it('AC-101: collapses dash runs and falls back to "agent" when empty', () => {
    expect(sanitizeAgentSlug('a --- b')).toBe('a-b');
    expect(sanitizeAgentSlug('///')).toBe('agent');
    expect(sanitizeAgentSlug('')).toBe('agent');
  });
});

describe('buildSnapshot', () => {
  it('AC-11: files come in R3 order; only the workflow is editable', () => {
    const { files } = buildSnapshot(input);
    expect(files.map((f) => f.path)).toEqual([
      AGENT_PATH,
      '.devdigest/skills/owasp-top-10.md',
      '.devdigest/skills/injection.md',
      '.devdigest/memory.jsonl',
      '.devdigest/runner/agent-runner.mjs',
      WORKFLOW_PATH,
    ]);
    expect(files.filter((f) => f.editable).map((f) => f.path)).toEqual([WORKFLOW_PATH]);
  });

  it('AC-12: the manifest parses with AgentManifest and mirrors the agent', () => {
    const { files } = buildSnapshot(input);
    const m = AgentManifest.parse(parse(files.find((f) => f.path === AGENT_PATH)!.contents));
    expect(m).toMatchObject({
      ci_fail_on: 'warning',
      provider: 'openai',
      model: 'gpt-4.1',
      strategy: 'single-pass',
      skills: ['owasp-top-10', 'injection'],
    });
  });

  it('AC-13: exactly one skill file per supplied skill, byte-identical body', () => {
    const { files } = buildSnapshot(input);
    const skillFiles = files.filter((f) => f.path.startsWith('.devdigest/skills/'));
    expect(skillFiles.map((f) => f.contents)).toEqual(['# OWASP\nCheck.', '# Injection']);
  });

  it('AC-14: memory.jsonl is empty (0 bytes)', () => {
    const f = buildSnapshot(input).files.find((x) => x.path === '.devdigest/memory.jsonl')!;
    expect(new TextEncoder().encode(f.contents).byteLength).toBe(0);
  });

  it('AC-11: the fingerprint is deterministic and equals fingerprintFiles over the same files', () => {
    const a = buildSnapshot(input);
    const b = buildSnapshot(structuredClone(input));
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const enc = new TextEncoder();
    expect(a.fingerprint).toBe(
      fingerprintFiles(a.files.map((f) => ({ path: f.path, bytes: enc.encode(f.contents) }))),
    );
  });

  it('AC-11: a one-byte change of any file (workflow, skill, gate) changes the fingerprint', () => {
    const base = buildSnapshot(input).fingerprint;
    expect(buildSnapshot({ ...input, workflow: input.workflow + '#\n' }).fingerprint).not.toBe(base);
    expect(buildSnapshot({ ...input, skills: [{ slug: 'owasp-top-10', body: 'x' }, input.skills[1]!] }).fingerprint).not.toBe(base);
    expect(buildSnapshot({ ...input, agent: { ...agent, ci_fail_on: 'never' } }).fingerprint).not.toBe(base);
  });

  it('AC-101: a skill slug that would escape the skills directory rejects the whole snapshot', () => {
    for (const slug of ['../evil', 'a/b', '.', '..', 'a\\b', '']) {
      expect(() => buildSnapshot({ ...input, skills: [{ slug, body: 'x' }] })).toThrow(/unsafe_snapshot_path/);
    }
  });

  it('AC-101: duplicate skill slugs (duplicate paths) are rejected', () => {
    expect(() =>
      buildSnapshot({ ...input, skills: [{ slug: 'dup', body: 'a' }, { slug: 'dup', body: 'b' }] }),
    ).toThrow(/unsafe_snapshot_path/);
  });
});

describe('assertSafeSnapshotPaths (AC-101)', () => {
  it('AC-101: accepts normal relative paths', () => {
    expect(() => assertSafeSnapshotPaths(['.devdigest/a.yaml', '.github/workflows/x.yml'])).not.toThrow();
  });

  it.each([
    ['absolute', '/etc/passwd'],
    ['dot-dot segment', '.devdigest/../x'],
    ['dot segment', './x'],
    ['empty segment', 'a//b'],
    ['backslash', 'a\\b'],
    ['empty path', ''],
    ['trailing slash', 'a/'],
  ])('AC-101: rejects %s', (_n, p) => {
    expect(() => assertSafeSnapshotPaths([p])).toThrow(/unsafe_snapshot_path/);
  });

  it('AC-101: rejects a path that occurs twice', () => {
    expect(() => assertSafeSnapshotPaths(['a/b', 'a/b'])).toThrow(/unsafe_snapshot_path/);
  });
});
