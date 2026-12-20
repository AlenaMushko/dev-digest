import { stringify } from 'yaml';
import { slugify } from '@devdigest/reviewer-core';
import { AgentManifest, type AgentManifestInput, type CiFile } from '@devdigest/shared';
import { CiError } from '../errors.js';
import { fingerprintFiles } from '../runner/fingerprint.js';

export interface SnapshotInput {
  agent: AgentManifestInput;
  /** Skills of `loadPromptSkills(agent)`, by slug, with their bodies. */
  skills: { slug: string; body: string }[];
  /** Final workflow text (generated or hand-edited). */
  workflow: string;
  runnerBundle: string;
}

export const WORKFLOW_PATH = '.github/workflows/devdigest-review.yml';
export const RUNNER_PATH = '.devdigest/runner/agent-runner.mjs';
export const MEMORY_PATH = '.devdigest/memory.jsonl';
export const manifestPath = (agentSlug: string) => `.devdigest/agents/${agentSlug}.yaml`;
export const skillPath = (skillSlug: string) => `.devdigest/skills/${skillSlug}.md`;

const SKILL_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** `slugify(name)` limited to `[a-z0-9-]`, dashes collapsed; `agent` when empty (R3). */
export function sanitizeAgentSlug(name: string): string {
  const s = slugify(name)
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'agent';
}

/** Rejects the whole snapshot with `422 unsafe_snapshot_path` on any unsafe path (AC-101). */
export function assertSafeSnapshotPaths(paths: string[]): void {
  const seen = new Set<string>();
  for (const p of paths) {
    const bad =
      typeof p !== 'string' ||
      p === '' ||
      p.startsWith('/') ||
      p.includes('\\') ||
      p.includes('\0') ||
      p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..') ||
      seen.has(p);
    if (bad) throw new CiError('unsafe_snapshot_path', `unsafe_snapshot_path: ${JSON.stringify(p)}`);
    seen.add(p);
  }
}

const text = (s: string) => new TextEncoder().encode(s);

/** Ordered export files (R3) plus their fingerprint. */
export function buildSnapshot(input: SnapshotInput): { files: CiFile[]; fingerprint: string } {
  const manifest = AgentManifest.parse({
    name: input.agent.name,
    provider: input.agent.provider,
    model: input.agent.model,
    system_prompt: input.agent.system_prompt,
    skills: input.skills.map((s) => s.slug),
    strategy: input.agent.strategy ?? 'auto',
    ci_fail_on: input.agent.ci_fail_on ?? 'critical',
  });
  for (const s of input.skills) {
    if (!SKILL_SLUG.test(s.slug)) throw new CiError('unsafe_snapshot_path', `unsafe_snapshot_path: skill ${JSON.stringify(s.slug)}`);
  }
  const files: CiFile[] = [
    {
      path: manifestPath(sanitizeAgentSlug(manifest.name)),
      contents: stringify(manifest, { lineWidth: 0 }),
      editable: false,
    },
    ...input.skills.map((s) => ({ path: skillPath(s.slug), contents: s.body, editable: false })),
    { path: MEMORY_PATH, contents: '', editable: false },
    { path: RUNNER_PATH, contents: input.runnerBundle, editable: false },
    { path: WORKFLOW_PATH, contents: input.workflow, editable: true },
  ];
  assertSafeSnapshotPaths(files.map((f) => f.path));
  return {
    files,
    fingerprint: fingerprintFiles(files.map((f) => ({ path: f.path, bytes: text(f.contents) }))),
  };
}
