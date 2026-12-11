import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as shared from '@devdigest/shared';
import {
  OnboardingTour,
  OnboardingState,
  OnboardingGenerateAccepted,
  OnboardingCoverage,
} from '@devdigest/shared';

/** Spec: specs/onboarding-generator/spec.md AC-35 (server side; the client copy has its own test). */

const section = {
  architecture: { kind: 'architecture', status: 'ok', reason: null, body_md: 'x', statements: [], diagram: null },
  critical: { kind: 'critical_paths', status: 'ok', reason: null, items: [] },
  run: { kind: 'run_locally', status: 'ok', reason: null, steps: [] },
  reading: { kind: 'reading_path', status: 'ok', reason: null, items: [] },
  tasks: { kind: 'first_tasks', status: 'ok', reason: null, items: [] },
};
const validTour = () => ({
  sections: [section.architecture, section.critical, section.run, section.reading, section.tasks].map((s) => ({ ...s })),
});

const coverage = {
  index_status: 'full',
  index_reason: null,
  files_indexed: 10,
  index_complete: true,
  index_bounded: 0,
  hotness_available: false,
  llm: 'ok',
  ecosystem: 'js_ts',
  index_sha: 'abc',
  head_sha: 'abc',
  head_matches_index: true,
  snapshot: 'consistent',
  manifests_read: ['package.json'],
  manifests_skipped: [{ path: 'Makefile', reason: 'not_found' }],
  packages_included: 0,
  packages_total: 0,
  shed: { excerpts: 0, dependencies: 0, endpoints: 0, packages: 0 },
  redactions: { input: {}, output: {} },
  dropped: { paths: 0, tasks: 0, statements: 0, commands: 0, comments: 0, explanations: 0 },
};

describe('OnboardingTour contract', () => {
  it('AC-35 accepts exactly five sections in the contract order with explicit nulls', () => {
    expect(OnboardingTour.safeParse(validTour()).success).toBe(true);
  });

  it('AC-35 accepts a fully populated tour (statements with evidence, items, steps, tasks with paths)', () => {
    const tour = validTour();
    Object.assign(tour.sections[0]!, {
      statements: [{ type: 'stack', text: 'Uses express', evidence: ['dep:express'] }],
      diagram: 'flowchart TD\n  n0["src"]',
    });
    Object.assign(tour.sections[1]!, { items: [{ id: 'c0', path: 'src/a.ts', explanation: null }] });
    Object.assign(tour.sections[2]!, { steps: [{ id: 'step:install', command: 'pnpm install', comment: 'deps' }] });
    Object.assign(tour.sections[4]!, {
      items: [{ title: 'Read', description: 'Open it', kind: 'read', evidence: ['file:src/a.ts'], paths: ['src/a.ts'] }],
    });
    expect(OnboardingTour.safeParse(tour).success).toBe(true);
  });

  it.each([
    ['four sections', (t: any) => (t.sections.length = 4)],
    ['six sections', (t: any) => t.sections.push({ ...section.tasks })],
    ['sections out of order', (t: any) => ([t.sections[0], t.sections[1]] = [t.sections[1], t.sections[0]])],
    ['an unknown section kind', (t: any) => (t.sections[1].kind = 'overview')],
    ['a section without reason (explicit null required)', (t: any) => delete t.sections[2].reason],
    ['an unknown status', (t: any) => (t.sections[0].status = 'great')],
    ['architecture without diagram key (nullable, not optional)', (t: any) => delete t.sections[0].diagram],
    ['architecture without body_md', (t: any) => delete t.sections[0].body_md],
    ['a statement with empty evidence', (t: any) => (t.sections[0].statements = [{ type: 'stack', text: 'x', evidence: [] }])],
    ['a statement with 6 evidence ids', (t: any) => (t.sections[0].statements = [{ type: 'stack', text: 'x', evidence: ['a', 'b', 'c', 'd', 'e', 'f'] }])],
    ['a statement text of 201 chars', (t: any) => (t.sections[0].statements = [{ type: 'stack', text: 'x'.repeat(201), evidence: ['a'] }])],
    ['a path item explanation of 121 chars', (t: any) => (t.sections[1].items = [{ id: 'c0', path: 'a', explanation: 'x'.repeat(121) }])],
    ['a path item without explanation key', (t: any) => (t.sections[3].items = [{ id: 'r0', path: 'a' }])],
    ['a run step comment of 81 chars', (t: any) => (t.sections[2].steps = [{ id: 's', command: 'c', comment: 'x'.repeat(81) }])],
    ['a task without paths', (t: any) => (t.sections[4].items = [{ title: 't', description: 'd', kind: 'read', evidence: ['a'] }])],
    ['a task with an unknown kind', (t: any) => (t.sections[4].items = [{ title: 't', description: 'd', kind: 'deploy', evidence: ['a'], paths: [] }])],
  ])('AC-35 rejects %s', (_name, mutate) => {
    const t = validTour();
    mutate(t);
    expect(OnboardingTour.safeParse(t).success).toBe(false);
  });
});

describe('OnboardingState / OnboardingGenerateAccepted contracts', () => {
  const record = {
    json: validTour(),
    generated_at: '2026-12-09T10:00:00.000Z',
    index_sha: 'abc',
    head_sha: 'abc',
    model: 'deepseek/deepseek-v4-flash',
    tokens_in: 1200,
    tokens_out: 800,
    coverage,
  };
  const generation = {
    generation_id: '3b0f6f48-9c43-4f0d-93b2-6c9f4e1d2a11',
    status: 'succeeded',
    error: null,
    requested_at: '2026-12-09T09:59:00.000Z',
    started_at: '2026-12-09T09:59:01.000Z',
    finished_at: '2026-12-09T10:00:00.000Z',
    model: 'deepseek/deepseek-v4-flash',
    tokens_in: 1200,
    tokens_out: 800,
    coverage,
  };

  it('AC-35 the GET response of AC-30 parses: never-generated state (all null), and a full state', () => {
    expect(
      OnboardingState.safeParse({ tour: null, latest_generation: null, stale: false, cooldown_retry_after_seconds: null })
        .success,
    ).toBe(true);
    expect(
      OnboardingState.safeParse({ tour: record, latest_generation: generation, stale: true, cooldown_retry_after_seconds: 42 })
        .success,
    ).toBe(true);
  });

  it('AC-35 a failed generation carries an error code and may have no tour', () => {
    expect(
      OnboardingState.safeParse({
        tour: null,
        latest_generation: { ...generation, status: 'failed', error: 'llm_timeout', finished_at: null, coverage: null },
        stale: false,
        cooldown_retry_after_seconds: null,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['unknown error code', { latest_generation: { ...generation, error: 'boom' } }],
    ['unknown status', { latest_generation: { ...generation, status: 'done' } }],
    ['missing stale', { stale: undefined }],
    ['missing cooldown_retry_after_seconds (explicit null required)', { cooldown_retry_after_seconds: undefined }],
    ['a tour whose json is not a tour', { tour: { ...record, json: { sections: [] } } }],
    ['a tour whose coverage lacks keys', { tour: { ...record, coverage: { index_status: 'full' } } }],
  ])('AC-35 OnboardingState rejects %s', (_n, patch) => {
    const base = { tour: record, latest_generation: generation, stale: false, cooldown_retry_after_seconds: null };
    expect(OnboardingState.safeParse({ ...base, ...patch }).success).toBe(false);
  });

  it('AC-35 the 202 body is { generation_id, status }', () => {
    expect(OnboardingGenerateAccepted.safeParse({ generation_id: generation.generation_id, status: 'queued' }).success).toBe(true);
    expect(OnboardingGenerateAccepted.safeParse({ status: 'queued' }).success).toBe(false);
  });

  it('AC-35 coverage requires the AC-23 keys', () => {
    expect(OnboardingCoverage.safeParse(coverage).success).toBe(true);
    for (const key of Object.keys(coverage)) {
      const copy: Record<string, unknown> = { ...coverage };
      delete copy[key];
      expect(OnboardingCoverage.safeParse(copy).success, `missing ${key}`).toBe(false);
    }
  });
});

describe('old Onboarding contracts are replaced', () => {
  it('AC-35 the old OnboardingLink / OnboardingSection / Onboarding exports are gone', () => {
    const exported = shared as Record<string, unknown>;
    expect(exported.OnboardingLink).toBeUndefined();
    expect(exported.OnboardingSection).toBeUndefined();
    expect(exported.Onboarding).toBeUndefined();
  });

  it('AC-35 the server and client copies of knowledge.ts are byte-identical', () => {
    const rel = 'src/vendor/shared/contracts/knowledge.ts';
    const server = readFileSync(path.resolve(__dirname, '..', rel));
    const client = readFileSync(path.resolve(__dirname, '../../client', rel));
    expect(server.equals(client)).toBe(true);
  });
});
