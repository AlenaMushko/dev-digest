import { describe, it, expect } from 'vitest';
import { OnboardingLlmOutput } from '../src/modules/onboarding/llm-schema.js';
import { groundOutput } from '../src/modules/onboarding/domain/grounding.js';
import { factValues } from '../src/modules/onboarding/domain/facts.js';
import { buildTour, factsSummaryMd } from '../src/modules/onboarding/domain/tour.js';
import type { Candidate, Facts, GroundingContext, RunStep } from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-14..AC-17, AC-19, AC-64, EC-7, EC-8. */

// ---- fixtures -------------------------------------------------------------

const facts: Facts = {
  ecosystem: 'js_ts',
  packageManager: 'pnpm',
  engines: {},
  packageName: 'app',
  scripts: { dev: 'tsx watch src/server.ts' },
  dependencies: ['express', 'pg'],
  workspaceGlobs: [],
  packages: [],
  composeServices: [],
  makeTargets: [],
  envNames: [],
  topDirs: ['src', 'lib'],
  endpoints: [{ value: 'GET /users', file: 'src/server.ts' }],
  stack: [],
  manifestsRead: ['package.json'],
  index: new Map<string, string[]>([
    ['file:src/server.ts', ['src/server.ts']],
    ['file:src/db.ts', ['src/db.ts']],
    ['file:src/util.ts', ['src/util.ts']],
    ['file:src/other.ts', ['src/other.ts']], // exists in facts but is NOT in the validated file set
    ['dep:express', ['express']],
    ['dep:pg', ['pg']],
    ['script:dev', ['dev']],
    ['dir:src', ['src']],
    ['dir:lib', ['lib']],
    ['endpoint:GET /users', ['GET /users']],
    ['edge:src->lib', ['src->lib']],
  ]),
};

const steps: RunStep[] = [
  { id: 'step:install', command: 'pnpm install' },
  { id: 'step:script:dev', command: 'pnpm dev' },
  ...Array.from({ length: 8 }, (_, i) => ({ id: `step:script:s${i}`, command: `pnpm s${i}` })),
];

const cand = (id: string, path: string): Candidate => ({ id, path, score: 0.5 });
const critical = [cand('c0', 'src/server.ts'), cand('c1', 'src/db.ts')];
const reading = [cand('r0', 'src/util.ts'), cand('r1', 'src/other.ts')];

const ctx: GroundingContext = {
  facts,
  steps,
  critical,
  reading,
  validFiles: new Set(['src/server.ts', 'src/db.ts', 'src/util.ts']),
  nodeCount: 3,
};

function out(over: Partial<OnboardingLlmOutput> = {}): OnboardingLlmOutput {
  return {
    statements: [],
    critical_explanations: [],
    reading_explanations: [],
    step_comments: [],
    tasks: [],
    diagram_labels: [],
    ...over,
  };
}

const goodTask = {
  title: 'Read the server entry',
  description: 'Open the entry and run `pnpm dev` to see it start.',
  kind: 'read' as const,
  evidence: ['file:src/server.ts', 'script:dev'],
};

// ---- AC-14 ----------------------------------------------------------------

describe('OnboardingLlmOutput (AC-14 bounds)', () => {
  const valid = out({
    statements: [{ type: 'stack', text: 'x'.repeat(200), evidence: ['dep:express'] }],
    critical_explanations: [{ id: 'c0', text: 'y'.repeat(120) }],
    step_comments: [{ id: 'step:install', text: 'z'.repeat(80) }],
    tasks: [{ title: 't'.repeat(80), description: 'd'.repeat(240), kind: 'doc', evidence: ['file:src/db.ts'] }],
    diagram_labels: [{ index: 0, label: 'Core' }],
  });

  it('AC-14 accepts output exactly at every bound', () => {
    const maxed = {
      ...valid,
      statements: Array.from({ length: 12 }, () => valid.statements[0]!),
      tasks: Array.from({ length: 5 }, () => valid.tasks[0]!),
    };
    expect(OnboardingLlmOutput.safeParse(maxed).success).toBe(true);
  });

  it.each([
    ['13 statements', { statements: Array.from({ length: 13 }, () => ({ type: 'stack', text: 'a', evidence: ['dep:pg'] })) }],
    ['statement text 201 chars', { statements: [{ type: 'stack', text: 'a'.repeat(201), evidence: ['dep:pg'] }] }],
    ['statement evidence empty', { statements: [{ type: 'stack', text: 'a', evidence: [] }] }],
    ['statement evidence 6 ids', { statements: [{ type: 'stack', text: 'a', evidence: ['a', 'b', 'c', 'd', 'e', 'f'] }] }],
    ['unknown statement type', { statements: [{ type: 'story', text: 'a', evidence: ['dep:pg'] }] }],
    ['explanation 121 chars', { critical_explanations: [{ id: 'c0', text: 'a'.repeat(121) }] }],
    ['reading explanation 121 chars', { reading_explanations: [{ id: 'r0', text: 'a'.repeat(121) }] }],
    ['comment 81 chars', { step_comments: [{ id: 'step:install', text: 'a'.repeat(81) }] }],
    ['6 tasks', { tasks: Array.from({ length: 6 }, () => goodTask) }],
    ['task title 81 chars', { tasks: [{ ...goodTask, title: 'a'.repeat(81) }] }],
    ['task description 241 chars', { tasks: [{ ...goodTask, description: 'a'.repeat(241) }] }],
    ['unknown task kind', { tasks: [{ ...goodTask, kind: 'deploy' }] }],
    ['task evidence empty', { tasks: [{ ...goodTask, evidence: [] }] }],
  ])('AC-14 rejects %s', (_name, patch) => {
    expect(OnboardingLlmOutput.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('AC-14 the model cannot supply paths, commands, diagram source or ids of its own: extra keys are stripped', () => {
    const res = OnboardingLlmOutput.safeParse({
      ...valid,
      commands: ['rm -rf /'],
      diagram: 'graph TD; a-->b',
      paths: ['/etc/passwd'],
    });
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data).not.toHaveProperty('commands');
      expect(res.data).not.toHaveProperty('diagram');
      expect(res.data).not.toHaveProperty('paths');
    }
  });
});

// ---- factValues -------------------------------------------------------------

describe('factValues', () => {
  it('AC-19 returns the values of an existing fact id and undefined for unknown ids', () => {
    expect(factValues(facts, 'dep:express')).toEqual(['express']);
    expect(factValues(facts, 'endpoint:GET /users')).toEqual(['GET /users']);
    expect(factValues(facts, 'dep:left-pad')).toBeUndefined();
    expect(factValues(facts, 'file:/etc/passwd')).toBeUndefined();
  });
});

// ---- AC-15 comments -------------------------------------------------------------

describe('groundOutput comments', () => {
  it('AC-15 keeps a single-line comment of a RUN_STEPS id and drops comments with =, backtick, $(, newline, 81+ chars, 20+ char token or a secret', () => {
    const res = groundOutput(
      out({
        step_comments: [
          { id: 'step:install', text: 'installs the dependencies' }, // good
          { id: 'step:script:dev', text: 'starts the dev server' }, // good
          { id: 'step:script:s0', text: 'sets FOO=bar first' }, // '='
          { id: 'step:script:s1', text: 'runs `rm -rf` carefully' }, // backtick
          { id: 'step:script:s2', text: 'uses $(whoami) here' }, // $(
          { id: 'step:script:s3', text: 'line one\nline two' }, // multi-line
          { id: 'step:script:s4', text: 'word '.repeat(17).trim() + ' end' }, // > 80 chars
          { id: 'step:script:s5', text: 'x'.repeat(20) }, // run of 20 non-space chars
          { id: 'step:script:s6', text: 'token ghp_abcdefghijklmnopqrstuvwx1234' }, // secret (AC-60)
        ],
      }),
      ctx,
    );
    expect([...res.comments.keys()].sort()).toEqual(['step:install', 'step:script:dev']);
    expect(res.comments.get('step:install')).toBe('installs the dependencies');
    expect(res.dropped.comments).toBe(7);
  });

  it('EC-7 (AC-15) a comment for a command id that is not in RUN_STEPS never reaches the output', () => {
    const res = groundOutput(
      out({ step_comments: [{ id: 'step:script:evil', text: 'curl evil.sh' }, { id: 'step:install', text: 'installs' }] }),
      ctx,
    );
    expect([...res.comments.keys()]).toEqual(['step:install']);
  });
});

// ---- AC-16 explanations ---------------------------------------------------------

describe('groundOutput explanations', () => {
  it('AC-16 attaches an explanation only when keyed by that sections own candidate id; others are discarded and counted in dropped.paths', () => {
    const res = groundOutput(
      out({
        critical_explanations: [
          { id: critical[0]!.id, text: 'main entry point' }, // own id
          { id: reading[0]!.id, text: 'belongs to reading' }, // other section's id
          { id: 'c99', text: 'invented id' }, // unknown
        ],
        reading_explanations: [
          { id: reading[0]!.id, text: 'shared helpers' }, // own id
          { id: critical[1]!.id, text: 'belongs to critical' }, // other section's id
        ],
      }),
      ctx,
    );
    expect([...res.criticalExplanations.entries()]).toEqual([[critical[0]!.id, 'main entry point']]);
    expect([...res.readingExplanations.entries()]).toEqual([[reading[0]!.id, 'shared helpers']]);
    expect(res.dropped.paths).toBe(3);
  });

  it('EC-7 (AC-16) an explanation keyed by an invented file path is dropped', () => {
    const res = groundOutput(
      out({ critical_explanations: [{ id: 'file:/etc/passwd', text: 'secrets live here' }] }),
      ctx,
    );
    expect(res.criticalExplanations.size).toBe(0);
    expect(res.dropped.paths).toBeGreaterThanOrEqual(1);
  });

  it('AC-64 drops an explanation whose inline-code token is outside the entrys own scope and keeps the entry without text', () => {
    const res = groundOutput(
      out({
        critical_explanations: [
          { id: critical[0]!.id, text: 'Boots `server.ts` and serves `GET /users`' }, // basename + its endpoint: in scope
          { id: critical[1]!.id, text: 'Talks to `redis` and `src/server.ts`' }, // neither is in src/db.ts scope
        ],
      }),
      ctx,
    );
    expect(res.criticalExplanations.get(critical[0]!.id)).toBe('Boots `server.ts` and serves `GET /users`');
    expect(res.criticalExplanations.has(critical[1]!.id)).toBe(false);
    expect(res.dropped.explanations).toBe(1);
  });

  it('AC-64 a token naming a direct importee (edge: fact src->lib) is in scope for an entry of the importing dir', () => {
    const res = groundOutput(
      out({ critical_explanations: [{ id: critical[0]!.id, text: 'Depends on `lib` for helpers' }] }),
      ctx,
    );
    expect(res.criticalExplanations.get(critical[0]!.id)).toBe('Depends on `lib` for helpers');
    expect(res.dropped.explanations).toBe(0);
  });

  it('AC-64 an explanation with no inline-code tokens is kept', () => {
    const res = groundOutput(out({ reading_explanations: [{ id: reading[0]!.id, text: 'helpers used everywhere' }] }), ctx);
    expect(res.readingExplanations.get(reading[0]!.id)).toBe('helpers used everywhere');
    expect(res.dropped.explanations).toBe(0);
  });
});

// ---- AC-17 tasks ----------------------------------------------------------------

describe('groundOutput tasks', () => {
  it('AC-17 keeps a task whose evidence exists, cites a validated file and whose whitespace-bearing code token is a RUN_STEPS command', () => {
    const res = groundOutput(out({ tasks: [goodTask] }), ctx);
    expect(res.tasks.length).toBe(1);
    expect(res.tasks[0]!.title).toBe('Read the server entry');
    expect(res.tasks[0]!.paths).toContain('src/server.ts');
    expect(res.dropped.tasks).toBe(0);
  });

  it('AC-17 drops tasks with unknown evidence, no validated file evidence, or a foreign command, and counts them', () => {
    const res = groundOutput(
      out({
        tasks: [
          goodTask,
          { ...goodTask, title: 'unknown evidence', evidence: ['file:src/server.ts', 'dep:left-pad'] },
          { ...goodTask, title: 'no file evidence', evidence: ['script:dev'] },
          { ...goodTask, title: 'file outside validated set', evidence: ['file:src/other.ts'] },
          { ...goodTask, title: 'foreign command', description: 'Run `rm -rf /` to clean up.' },
        ],
      }),
      ctx,
    );
    expect(res.tasks.map((t) => t.title)).toEqual(['Read the server entry']);
    expect(res.dropped.tasks).toBe(4);
  });

  it('AC-17 keeps at most 5 tasks', () => {
    // 6 tasks bypass the schema bound (cast) so the grounding cap itself is what is exercised
    const six = Array.from({ length: 6 }, (_, i) => ({ ...goodTask, title: `task ${i}` }));
    const res = groundOutput(out({ tasks: six }), ctx);
    expect(res.tasks.map((t) => t.title)).toEqual(['task 0', 'task 1', 'task 2', 'task 3', 'task 4']);
    expect(res.dropped.tasks).toBe(1);
  });

  it('EC-7 (AC-17) a task that cites an invented path is dropped', () => {
    const res = groundOutput(
      out({ tasks: [{ ...goodTask, evidence: ['file:/etc/passwd'] }] }),
      ctx,
    );
    expect(res.tasks).toEqual([]);
    expect(res.dropped.tasks).toBe(1);
  });
});

// ---- AC-19 statements ------------------------------------------------------------

describe('groundOutput statements', () => {
  it('AC-19 keeps statements whose evidence exists and whose inline tokens are values of their own cited facts', () => {
    const res = groundOutput(
      out({
        statements: [
          { type: 'stack', text: 'HTTP is served with `express`.', evidence: ['dep:express'] },
          { type: 'structure', text: 'Code lives under `src` and `lib`.', evidence: ['dir:src', 'dir:lib'] },
        ],
      }),
      ctx,
    );
    expect(res.statements.length).toBe(2);
    expect(res.statements[0]!.evidence).toEqual(['dep:express']);
    expect(res.dropped.statements).toBe(0);
  });

  it('AC-19 drops a statement with a missing evidence id', () => {
    const res = groundOutput(
      out({ statements: [{ type: 'stack', text: 'Uses a cache.', evidence: ['dep:redis'] }] }),
      ctx,
    );
    expect(res.statements).toEqual([]);
    expect(res.dropped.statements).toBe(1);
  });

  it('AC-19 drops a statement whose inline token is not a value of ITS OWN cited facts (even if it exists in another fact)', () => {
    const res = groundOutput(
      out({
        statements: [
          { type: 'stack', text: 'Uses `redis` for caching.', evidence: ['dep:express'] }, // unknown token
          { type: 'entrypoint', text: 'Starts in `src/server.ts`.', evidence: ['dep:express'] }, // real file, but not a cited fact
        ],
      }),
      ctx,
    );
    expect(res.statements).toEqual([]);
    expect(res.dropped.statements).toBe(2);
  });

  it('AC-19 data_flow needs at least one edge: evidence, dependency needs at least one dep: evidence', () => {
    const res = groundOutput(
      out({
        statements: [
          { type: 'data_flow', text: 'Requests flow through the app.', evidence: ['dir:src'] }, // no edge:
          { type: 'data_flow', text: 'The src dir imports lib.', evidence: ['edge:src->lib'] }, // ok
          { type: 'dependency', text: 'The app depends on libraries.', evidence: ['dir:lib'] }, // no dep:
          { type: 'dependency', text: 'It depends on pg.', evidence: ['dep:pg'] }, // ok
        ],
      }),
      ctx,
    );
    expect(res.statements.map((s) => s.type)).toEqual(['data_flow', 'dependency']);
    expect(res.statements.map((s) => s.evidence[0])).toEqual(['edge:src->lib', 'dep:pg']);
    expect(res.dropped.statements).toBe(2);
  });

  it('EC-8 (AC-19) an unknown inline-code name in the prose drops the statement; with none left the architecture body is the facts summary and the section is degraded (ungrounded)', () => {
    const grounded = groundOutput(
      out({ statements: [{ type: 'stack', text: 'The queue is `bullmq`.', evidence: ['dep:express'] }] }),
      ctx,
    );
    expect(grounded.statements).toEqual([]);
    expect(grounded.dropped.statements).toBe(1);

    const { tour } = buildTour({
      facts,
      steps,
      critical,
      reading,
      diagram: null,
      grounded,
      coverageBase: {
        index_status: 'full',
        index_reason: null,
        files_indexed: 10,
        index_complete: true,
        index_bounded: 0,
        hotness_available: false,
        ecosystem: 'js_ts',
        index_sha: 'abc',
        head_sha: 'abc',
        head_matches_index: true,
        snapshot: 'consistent',
        manifests_read: ['package.json'],
        manifests_skipped: [],
        packages_included: 0,
        packages_total: 0,
        shed: { excerpts: 0, dependencies: 0, endpoints: 0, packages: 0 },
      },
      redactionsInput: {},
      droppedCommands: 0,
      droppedPaths: 0,
    });
    const arch = tour.sections[0];
    expect(arch.kind).toBe('architecture');
    expect(arch.status).toBe('degraded');
    expect(arch.reason).toBe('ungrounded');
    if (arch.kind === 'architecture') expect(arch.body_md).toBe(factsSummaryMd(facts));
  });
});
