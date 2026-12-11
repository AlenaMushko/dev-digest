import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OnboardingArchitectureSection, OnboardingComponent, OnboardingTour } from '@devdigest/shared';
import { parseStoredTour } from '../src/modules/onboarding/domain/lifecycle.js';

/**
 * Spec: specs/onboarding-generator/system-diagram/spec.md AC-19, AC-20, EC-21 (server side).
 * Regression locks: the contract is a Wave 0 deliverable, so these are green right after Wave 0.
 */
const component = (over: Record<string, unknown> = {}) => ({
  index: 0,
  kind: 'client',
  name: 'React',
  version: '18',
  evidence: ['manifest:fe/package.json'],
  ...over,
});
const architecture = (extra: Record<string, unknown> = {}) => ({
  kind: 'architecture',
  status: 'ok',
  reason: null,
  body_md: 'x',
  statements: [],
  diagram: null,
  ...extra,
});
const tour = (arch: Record<string, unknown>) => ({
  sections: [
    arch,
    { kind: 'critical_paths', status: 'ok', reason: null, items: [] },
    { kind: 'run_locally', status: 'ok', reason: null, steps: [] },
    { kind: 'reading_path', status: 'ok', reason: null, items: [] },
    { kind: 'first_tasks', status: 'ok', reason: null, items: [] },
  ],
});

describe('OnboardingComponent / components contract', () => {
  it('AC-19 accepts a valid component, a null version, and 1..5 evidence ids', () => {
    expect(OnboardingComponent.safeParse(component()).success).toBe(true);
    expect(OnboardingComponent.safeParse(component({ version: null })).success).toBe(true);
    expect(OnboardingComponent.safeParse(component({ evidence: ['a', 'b', 'c', 'd', 'e'] })).success).toBe(true);
  });

  it.each([
    ['unknown kind', { kind: 'cdn' }],
    ['version missing (explicit null required)', { version: undefined }],
    ['version over 20 chars', { version: '1'.repeat(21) }],
    ['name over 60 chars', { name: 'n'.repeat(61) }],
    ['index 12', { index: 12 }],
    ['index -1', { index: -1 }],
    ['empty evidence', { evidence: [] }],
    ['six evidence ids', { evidence: ['a', 'b', 'c', 'd', 'e', 'f'] }],
  ])('AC-19 rejects a component with %s', (_n, over) => {
    expect(OnboardingComponent.safeParse(component(over)).success).toBe(false);
  });

  it('AC-19 accepts all nine kinds', () => {
    for (const kind of ['proxy', 'client', 'server', 'auth', 'database', 'cache', 'queue', 'storage', 'email']) {
      expect(OnboardingComponent.safeParse(component({ kind })).success).toBe(true);
    }
  });

  it('AC-19 the architecture section gains exactly one OPTIONAL field "components" (max 12); existing fields stay required', () => {
    expect(OnboardingArchitectureSection.safeParse(architecture()).success).toBe(true);
    expect(OnboardingArchitectureSection.shape.components.isOptional()).toBe(true);
    expect(OnboardingArchitectureSection.safeParse(architecture({ components: [component()] })).success).toBe(true);
    const twelve = Array.from({ length: 12 }, (_, i) => component({ index: i }));
    expect(OnboardingArchitectureSection.safeParse(architecture({ components: twelve })).success).toBe(true);
    expect(OnboardingArchitectureSection.safeParse(architecture({ components: [...twelve, component()] })).success).toBe(false);
    const { diagram: _d, ...noDiagram } = architecture();
    expect(OnboardingArchitectureSection.safeParse(noDiagram).success).toBe(false);
  });

  it('AC-19 the server and client copies of knowledge.ts are byte-identical', () => {
    const root = path.resolve(__dirname, '../..');
    const a = readFileSync(path.join(root, 'server/src/vendor/shared/contracts/knowledge.ts'));
    const b = readFileSync(path.join(root, 'client/src/vendor/shared/contracts/knowledge.ts'));
    expect(a.equals(b)).toBe(true);
  });
});

describe('parseStoredTour with components', () => {
  it('AC-20 a stored tour without components parses deeply equal to the input, with no components key added', () => {
    const input = JSON.parse(JSON.stringify(tour(architecture())));
    const out = parseStoredTour(input);
    expect(out).toEqual(input);
    expect(Object.keys(out!.sections[0]!)).not.toContain('components');
  });

  it('AC-20 a stored tour with valid components keeps them', () => {
    const input = JSON.parse(JSON.stringify(tour(architecture({ components: [component(), component({ index: 1, kind: 'server', name: 'NestJS', version: null })] }))));
    expect(parseStoredTour(input)).toEqual(input);
    expect(OnboardingTour.safeParse(input).success).toBe(true);
  });

  it.each([
    ['unknown kind', [component({ kind: 'cdn' })]],
    ['more than 12 components', Array.from({ length: 13 }, (_, i) => component({ index: i % 12 }))],
    ['empty evidence', [component({ evidence: [] })]],
    ['six evidence ids', [component({ evidence: ['a', 'b', 'c', 'd', 'e', 'f'] })]],
  ])('EC-21 (AC-20) a stored tour with invalid components (%s) gives tour = null and never throws', (_n, components) => {
    const input = JSON.parse(JSON.stringify(tour(architecture({ components }))));
    expect(() => parseStoredTour(input)).not.toThrow();
    expect(parseStoredTour(input)).toBeNull();
  });
});
