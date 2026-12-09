import { describe, it, expect } from 'vitest';
import { OnboardingCoverage, OnboardingTour } from '@devdigest/shared';
import type { OnboardingTour as TourType } from '@devdigest/shared';
import { buildTour, factsSummaryMd } from '../src/modules/onboarding/domain/tour.js';
import { parseStoredTour } from '../src/modules/onboarding/domain/lifecycle.js';
import type {
  Candidate,
  Facts,
  GroundedOutput,
  RunStep,
  TourInput,
} from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-15, AC-16, AC-20..AC-23, AC-36, AC-62, EC-14, EC-26. */

const facts: Facts = {
  ecosystem: 'js_ts',
  packageManager: 'pnpm',
  engines: { node: '>=20' },
  packageName: 'app',
  scripts: { dev: 'tsx watch src/server.ts' },
  dependencies: ['express'],
  workspaceGlobs: [],
  packages: [],
  composeServices: [],
  makeTargets: [],
  envNames: [],
  topDirs: ['src'],
  endpoints: [],
  stack: [],
  manifestsRead: ['package.json'],
  index: new Map([
    ['file:src/server.ts', ['src/server.ts']],
    ['dep:express', ['express']],
  ]),
};

const steps: RunStep[] = [
  { id: 'step:install', command: 'pnpm install' },
  { id: 'step:script:dev', command: 'pnpm dev' },
];
const critical: Candidate[] = [
  { id: 'c0', path: 'src/server.ts', score: 0.9 },
  { id: 'c1', path: 'src/db.ts', score: 0.5 },
];
const reading: Candidate[] = [
  { id: 'r0', path: 'src/server.ts', score: 0.9 },
  { id: 'r1', path: 'src/util.ts', score: 0.4 },
];

const grounded: GroundedOutput = {
  statements: [{ type: 'stack', text: 'HTTP is served with `express`.', evidence: ['dep:express'] }],
  criticalExplanations: new Map([['c0', 'main entry point']]),
  readingExplanations: new Map([['r1', 'shared helpers']]),
  comments: new Map([['step:script:dev', 'starts the dev server']]),
  tasks: [
    {
      title: 'Read the server',
      description: 'Open the entry.',
      kind: 'read',
      evidence: ['file:src/server.ts'],
      paths: ['src/server.ts'],
    },
  ],
  diagramLabels: new Map(),
  dropped: { paths: 2, tasks: 1, statements: 3, commands: 0, comments: 4, explanations: 5 },
  redactionsOutput: { github: 2 },
};

const coverageBase: TourInput['coverageBase'] = {
  index_status: 'full',
  index_reason: null,
  files_indexed: 120,
  index_complete: true,
  index_bounded: 0,
  hotness_available: false,
  ecosystem: 'js_ts',
  index_sha: 'abc123',
  head_sha: 'abc123',
  head_matches_index: true,
  snapshot: 'consistent',
  manifests_read: ['package.json'],
  manifests_skipped: [{ path: 'Makefile', reason: 'not_found' }],
  packages_included: 0,
  packages_total: 0,
  shed: { excerpts: 1, dependencies: 0, endpoints: 0, packages: 0 },
};

const DIAGRAM = { source: 'flowchart TD\n  n0["src"]', nodes: [{ index: 0, dir: 'src', score: 0.9 }] };

function input(over: Partial<TourInput> = {}): TourInput {
  return {
    facts,
    steps,
    critical,
    reading,
    diagram: DIAGRAM,
    grounded,
    coverageBase,
    redactionsInput: { sk: 1 },
    droppedCommands: 0,
    droppedPaths: 0,
    ...over,
  };
}

const section = <K extends TourType['sections'][number]['kind']>(tour: TourType, kind: K) =>
  tour.sections.find((s) => s.kind === kind) as Extract<TourType['sections'][number], { kind: K }>;

describe('buildTour — full index with validated LLM content', () => {
  it('AC-21 builds exactly the five contract sections in order, all ok', () => {
    const { tour } = buildTour(input());
    expect(OnboardingTour.safeParse(tour).success).toBe(true);
    expect(tour.sections.map((s) => s.kind)).toEqual([
      'architecture',
      'critical_paths',
      'run_locally',
      'reading_path',
      'first_tasks',
    ]);
    expect(tour.sections.map((s) => s.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(tour.sections.every((s) => s.reason === null)).toBe(true);
  });

  it('AC-16 critical-path and reading-path entries are exactly the candidate sets; explanations attach only where grounded, else null', () => {
    const { tour } = buildTour(input());
    expect(section(tour, 'critical_paths').items.map((i) => [i.path, i.explanation])).toEqual([
      ['src/server.ts', 'main entry point'],
      ['src/db.ts', null],
    ]);
    expect(section(tour, 'reading_path').items.map((i) => [i.path, i.explanation])).toEqual([
      ['src/server.ts', null],
      ['src/util.ts', 'shared helpers'],
    ]);
  });

  it('AC-15 run steps are rendered only from RUN_STEPS, in order, with the grounded comment or null', () => {
    const { tour } = buildTour(input());
    expect(section(tour, 'run_locally').steps.map((s) => [s.id, s.command, s.comment])).toEqual([
      ['step:install', 'pnpm install', null],
      ['step:script:dev', 'pnpm dev', 'starts the dev server'],
    ]);
  });

  it('AC-21 the architecture section carries the grounded statements, rendered body and the server-built diagram', () => {
    const { tour } = buildTour(input());
    const arch = section(tour, 'architecture');
    expect(arch.statements).toEqual(grounded.statements);
    expect(arch.body_md).toContain('express');
    expect(arch.diagram).toBe(DIAGRAM.source);
    expect(section(tour, 'first_tasks').items).toEqual(grounded.tasks);
  });

  it.each([true, false, null] as const)(
    'AC-20 on a full index with index_complete=%s the rank sections stay ok',
    (complete) => {
      const { tour, coverage } = buildTour(
        input({
          coverageBase: {
            ...coverageBase,
            index_complete: complete,
            index_bounded: complete === null ? null : complete ? 0 : 120,
          },
        }),
      );
      expect(section(tour, 'critical_paths').status).toBe('ok');
      expect(section(tour, 'reading_path').status).toBe('ok');
      expect(section(tour, 'first_tasks').status).toBe('ok');
      expect(coverage.index_complete).toBe(complete);
    },
  );

  it('EC-14 (AC-20) a full index that is capped (bounded > 0) keeps sections ok', () => {
    const { tour, coverage } = buildTour(
      input({ coverageBase: { ...coverageBase, index_complete: false, index_bounded: 120 } }),
    );
    expect(tour.sections.map((s) => s.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(coverage.index_bounded).toBe(120);
  });
});

describe('buildTour — index not full', () => {
  it.each([
    ['partial', null, 'index_partial'],
    ['degraded', null, 'index_degraded'],
    ['failed', null, 'index_failed'],
    ['none', 'flag_off', 'flag_off'],
  ] as const)(
    'AC-20 index status %s (reason %s): rank sections unavailable with reason %s and no items; architecture and run steps still built',
    (status, indexReason, expectedReason) => {
      const { tour } = buildTour(
        input({
          critical: [],
          reading: [],
          coverageBase: { ...coverageBase, index_status: status, index_reason: indexReason, index_complete: null, index_bounded: null },
          grounded: { ...grounded, tasks: [], criticalExplanations: new Map(), readingExplanations: new Map() },
        }),
      );
      for (const kind of ['critical_paths', 'reading_path', 'first_tasks'] as const) {
        const s = section(tour, kind);
        expect(s.status).toBe('unavailable');
        expect(s.reason).toBe(expectedReason);
        expect(s.items).toEqual([]);
      }
      const arch = section(tour, 'architecture');
      expect(arch.status).not.toBe('unavailable');
      expect(arch.body_md.length).toBeGreaterThan(0);
      const run = section(tour, 'run_locally');
      expect(run.status).not.toBe('unavailable');
      expect(run.steps.map((s) => s.command)).toEqual(['pnpm install', 'pnpm dev']);
    },
  );

  it('EC-14 (AC-20) a partial index flagged repo_too_large leaves the rank sections unavailable', () => {
    const { tour } = buildTour(
      input({
        critical: [],
        reading: [],
        coverageBase: { ...coverageBase, index_status: 'partial', index_reason: 'repo_too_large', index_complete: null, index_bounded: null },
      }),
    );
    expect(section(tour, 'critical_paths').status).toBe('unavailable');
    expect(section(tour, 'reading_path').status).toBe('unavailable');
    expect(section(tour, 'first_tasks').status).toBe('unavailable');
  });
});

describe('buildTour — skeleton (LLM failed or not called)', () => {
  const skeleton = () => buildTour(input({ grounded: null }));

  it('AC-22 architecture is the facts summary plus the deterministic diagram, degraded', () => {
    const { tour } = skeleton();
    const arch = section(tour, 'architecture');
    expect(arch.status).toBe('degraded');
    expect(arch.body_md).toBe(factsSummaryMd(facts));
    expect(arch.statements).toEqual([]);
    expect(arch.diagram).toBe(DIAGRAM.source);
  });

  it('AC-22 critical and reading paths are lists without explanations (degraded), run steps have no comments, first tasks unavailable', () => {
    const { tour } = skeleton();
    const crit = section(tour, 'critical_paths');
    expect(crit.status).toBe('degraded');
    expect(crit.items.map((i) => [i.path, i.explanation])).toEqual([
      ['src/server.ts', null],
      ['src/db.ts', null],
    ]);
    const read = section(tour, 'reading_path');
    expect(read.status).toBe('degraded');
    expect(read.items.every((i) => i.explanation === null)).toBe(true);
    const run = section(tour, 'run_locally');
    expect(run.steps.map((s) => s.command)).toEqual(['pnpm install', 'pnpm dev']);
    expect(run.steps.every((s) => s.comment === null)).toBe(true);
    const tasks = section(tour, 'first_tasks');
    expect(tasks.status).toBe('unavailable');
    expect(tasks.items).toEqual([]);
    expect(OnboardingTour.safeParse(tour).success).toBe(true);
  });

  it('AC-22 coverage.llm is failed for the skeleton and ok for validated content', () => {
    expect(skeleton().coverage.llm).toBe('failed');
    expect(buildTour(input()).coverage.llm).toBe('ok');
  });

  it('AC-21 the same input twice gives an identical tour (deterministic)', () => {
    expect(buildTour(input({ grounded: null }))).toEqual(buildTour(input({ grounded: null })));
  });
});

describe('buildTour — ecosystem other', () => {
  const python: Facts = {
    ...facts,
    ecosystem: 'other',
    scripts: {},
    dependencies: [],
    manifestsRead: ['pyproject.toml'],
    stack: ['python >=3.11'],
    index: new Map(),
  };

  it('AC-62 a python-only repo without Makefile or compose has How to run locally unavailable with reason no_run_facts', () => {
    const { tour, coverage } = buildTour(
      input({
        facts: python,
        steps: [],
        critical: [],
        reading: [],
        grounded: null,
        coverageBase: { ...coverageBase, ecosystem: 'other', index_status: 'partial', index_complete: null, index_bounded: null },
      }),
    );
    const run = section(tour, 'run_locally');
    expect(run.status).toBe('unavailable');
    expect(run.reason).toBe('no_run_facts');
    expect(run.steps).toEqual([]);
    expect(coverage.ecosystem).toBe('other');
  });

  it('AC-62 an ecosystem-other repo that has a compose file still gets its run steps', () => {
    const { tour } = buildTour(
      input({
        facts: { ...python, composeServices: ['api'], manifestsRead: ['pyproject.toml', 'compose.yml'] },
        steps: [{ id: 'step:compose', command: 'docker compose up -d' }],
        grounded: null,
        coverageBase: { ...coverageBase, ecosystem: 'other' },
      }),
    );
    const run = section(tour, 'run_locally');
    expect(run.status).not.toBe('unavailable');
    expect(run.steps.map((s) => s.command)).toEqual(['docker compose up -d']);
  });
});

describe('buildTour — coverage (AC-23)', () => {
  it('AC-23 the coverage object parses with the contract and carries every key with the supplied values', () => {
    const { coverage } = buildTour(input({ droppedCommands: 3 }));
    expect(OnboardingCoverage.safeParse(coverage).success).toBe(true);
    expect(coverage).toMatchObject({
      index_status: 'full',
      files_indexed: 120,
      index_complete: true,
      index_bounded: 0,
      hotness_available: false,
      llm: 'ok',
      ecosystem: 'js_ts',
      index_sha: 'abc123',
      head_sha: 'abc123',
      head_matches_index: true,
      snapshot: 'consistent',
      manifests_read: ['package.json'],
      manifests_skipped: [{ path: 'Makefile', reason: 'not_found' }],
      packages_included: 0,
      packages_total: 0,
      shed: { excerpts: 1, dependencies: 0, endpoints: 0, packages: 0 },
    });
  });

  it('AC-23 redactions carry the input counts and the grounded output counts; dropped carries the grounding counts plus dropped commands', () => {
    const { coverage } = buildTour(input({ droppedCommands: 3 }));
    expect(coverage.redactions).toEqual({ input: { sk: 1 }, output: { github: 2 } });
    expect(coverage.dropped.commands).toBe(3);
    expect(coverage.dropped.paths).toBe(2);
    expect(coverage.dropped.tasks).toBe(1);
    expect(coverage.dropped.statements).toBe(3);
    expect(coverage.dropped.comments).toBe(4);
    expect(coverage.dropped.explanations).toBe(5);
  });

  it('AC-23 a skeleton has no output redactions and zero grounding drops', () => {
    const { coverage } = buildTour(input({ grounded: null, droppedCommands: 1 }));
    expect(coverage.redactions.output).toEqual({});
    expect(coverage.dropped).toMatchObject({ tasks: 0, statements: 0, comments: 0, explanations: 0, commands: 1 });
  });
});

describe('parseStoredTour', () => {
  const valid: TourType = {
    sections: [
      { kind: 'architecture', status: 'ok', reason: null, body_md: 'x', statements: [], diagram: null },
      { kind: 'critical_paths', status: 'ok', reason: null, items: [] },
      { kind: 'run_locally', status: 'ok', reason: null, steps: [] },
      { kind: 'reading_path', status: 'ok', reason: null, items: [] },
      { kind: 'first_tasks', status: 'ok', reason: null, items: [] },
    ],
  };

  it('AC-36 returns the tour for valid stored json', () => {
    expect(parseStoredTour(JSON.parse(JSON.stringify(valid)))).toEqual(valid);
  });

  it.each([
    ['null', null],
    ['a string', 'not a tour'],
    ['an empty object', {}],
    ['four sections', { sections: valid.sections.slice(0, 4) }],
    ['sections out of order', { sections: [valid.sections[1], valid.sections[0], ...valid.sections.slice(2)] }],
    ['a section missing reason', { sections: valid.sections.map((s, i) => (i === 0 ? { ...s, reason: undefined } : s)) }],
    ['the old Onboarding shape', { sections: [{ kind: 'overview', title: 't', body: 'b', links: [] }] }],
  ])('EC-26 (AC-36) corrupt stored json (%s) gives null and never throws', (_name, json) => {
    expect(() => parseStoredTour(json)).not.toThrow();
    expect(parseStoredTour(json)).toBeNull();
  });
});
