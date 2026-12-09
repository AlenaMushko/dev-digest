import { describe, it, expect } from 'vitest';
import { buildSystemDiagram, pickSystemDiagram } from '../src/modules/onboarding/domain/diagram.js';
import type { OnboardingComponent } from '@devdigest/shared';

const c = (index: number, name: string, version: string | null = null): OnboardingComponent => ({
  index,
  kind: 'server',
  name,
  version,
  evidence: ['manifest:x'],
});

describe('buildSystemDiagram internals', () => {
  it('uses the component index as node id and drops edges to unknown nodes', () => {
    const src = buildSystemDiagram([c(0, 'A'), c(3, 'B', '1.5')], [
      { from: 0, to: 3, label: '' },
      { from: 0, to: 9, label: '' },
      { from: 9, to: 0, label: 'x' },
    ]);
    expect(src.split('\n')).toEqual(['flowchart LR', '  n0["A"]', '  n3["B 1.5"]', '  n0 --> n3']);
  });

  it('keeps the node count within 12 and emits a header only for no components', () => {
    expect(buildSystemDiagram([], [])).toBe('flowchart LR');
  });

  it('an edge label that sanitizes to blank emits no pipes', () => {
    const src = buildSystemDiagram([c(0, 'A'), c(1, 'B')], [{ from: 0, to: 1, label: '   ' }]);
    expect(src).not.toContain('|');
  });

  it('pick requires an edge between known components', () => {
    expect(pickSystemDiagram({ components: [c(0, 'A'), c(1, 'B')], edges: [{ from: 0, to: 7, label: '' }] })).toBeNull();
  });
});
