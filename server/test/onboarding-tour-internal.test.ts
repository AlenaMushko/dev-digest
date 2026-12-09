import { describe, it, expect } from 'vitest';
import { OnboardingCoverage } from '@devdigest/shared';
import { buildTour, factsSummaryMd } from '../src/modules/onboarding/domain/tour.js';
import type { Facts, GroundedOutput, TourInput } from '../src/modules/onboarding/types.js';

const facts: Facts = {
  ecosystem: 'js_ts', packageManager: 'pnpm', engines: { node: '>=20' }, packageName: 'app', scripts: {},
  dependencies: ['express'], workspaceGlobs: [], packages: [], composeServices: [], makeTargets: [],
  envNames: [], topDirs: ['src'], endpoints: [], stack: [], manifestsRead: ['package.json'], index: new Map(),
};
const base: TourInput['coverageBase'] = {
  index_status: 'full', index_reason: null, files_indexed: 1, index_complete: true, index_bounded: 0,
  hotness_available: false, ecosystem: 'js_ts', index_sha: 'a', head_sha: 'a', head_matches_index: true,
  snapshot: 'consistent', manifests_read: [], manifests_skipped: [], packages_included: 0, packages_total: 0,
  shed: { excerpts: 0, dependencies: 0, endpoints: 0, packages: 0 },
};
const noneGrounded = (over: Partial<GroundedOutput> = {}): GroundedOutput => ({
  statements: [{ type: 'stack', text: 'x `express`', evidence: ['dep:express'] }],
  criticalExplanations: new Map(), readingExplanations: new Map(), comments: new Map(), tasks: [],
  diagramLabels: new Map(), dropped: { paths: 0, tasks: 0, statements: 0, commands: 0, comments: 0, explanations: 0 },
  redactionsOutput: {}, ...over,
});
const input = (over: Partial<TourInput> = {}): TourInput => ({
  facts, steps: [{ id: 's', command: 'pnpm i' }], critical: [], reading: [], diagram: null,
  grounded: noneGrounded(), coverageBase: base, redactionsInput: {}, droppedCommands: 0, droppedPaths: 0, ...over,
});
const status = (t: ReturnType<typeof buildTour>, i: number) => [t.tour.sections[i].status, t.tour.sections[i].reason];

describe('buildTour internals', () => {
  it('S7 repo_too_large reason becomes index_repo_too_large; flag_off wins', () => {
    const a = buildTour(input({ coverageBase: { ...base, index_status: 'partial', index_reason: 'repo_too_large' } }));
    expect(status(a, 1)).toEqual(['unavailable', 'index_repo_too_large']);
    const b = buildTour(input({ coverageBase: { ...base, index_status: 'none', index_reason: 'flag_off' } }));
    expect(status(b, 4)).toEqual(['unavailable', 'flag_off']);
  });

  it('S12 tasks proposed but all dropped is degraded/ungrounded; none proposed is ok and empty', () => {
    const dropped = { paths: 0, tasks: 2, statements: 0, commands: 0, comments: 0, explanations: 0 };
    expect(status(buildTour(input({ grounded: noneGrounded({ dropped }) })), 4)).toEqual(['degraded', 'ungrounded']);
    expect(status(buildTour(input()), 4)).toEqual(['ok', null]);
  });

  it('skeleton reasons are llm_failed and the coverage parses', () => {
    const r = buildTour(input({ grounded: null }));
    expect(status(r, 4)).toEqual(['unavailable', 'llm_failed']);
    expect(status(r, 0)).toEqual(['degraded', 'llm_failed']);
    expect(OnboardingCoverage.safeParse(r.coverage).success).toBe(true);
  });

  it('factsSummaryMd is deterministic and mentions facts only', () => {
    expect(factsSummaryMd(facts)).toBe(factsSummaryMd(facts));
    expect(factsSummaryMd(facts)).toContain('`express`');
  });
});
