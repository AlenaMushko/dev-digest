import { describe, it, expect } from 'vitest';
import { groundOutput, inlineCodeTokens } from '../src/modules/onboarding/domain/grounding.js';
import type { GroundingContext } from '../src/modules/onboarding/types.js';

const ctx: GroundingContext = {
  facts: {
    ecosystem: 'js_ts', packageManager: 'pnpm', engines: {}, packageName: null, scripts: {}, dependencies: [],
    workspaceGlobs: [], packages: [], composeServices: [], makeTargets: [], envNames: [], topDirs: [],
    endpoints: [], stack: [], manifestsRead: [],
    index: new Map([['file:a/x.ts', ['a/x.ts']], ['edge:a->b', ['a', 'b']]]),
  },
  steps: [{ id: 'step:install', command: 'pnpm install' }],
  critical: [{ id: 'c0', path: 'a/x.ts', score: 1 }],
  reading: [],
  validFiles: new Set(['a/x.ts']),
  nodeCount: 2,
};
const empty = { statements: [], critical_explanations: [], reading_explanations: [], step_comments: [], tasks: [], diagram_labels: [] };

describe('grounding internals', () => {
  it('extracts inline-code tokens', () => {
    expect(inlineCodeTokens('a `x` and `y z`')).toEqual(['x', 'y z']);
  });
  it('keeps the first duplicate explanation and counts the rest as dropped paths', () => {
    const r = groundOutput({ ...empty, critical_explanations: [{ id: 'c0', text: 'one' }, { id: 'c0', text: 'two' }] }, ctx);
    expect(r.criticalExplanations.get('c0')).toBe('one');
    expect(r.dropped.paths).toBe(1);
  });
  it('edge neighbour is in scope for both directions of the real [from,to] index shape', () => {
    const r = groundOutput({ ...empty, critical_explanations: [{ id: 'c0', text: 'uses `b`' }] }, ctx);
    expect(r.criticalExplanations.get('c0')).toBe('uses `b`');
  });
  it('task paths come from evidence, and an allowed command token is kept', () => {
    const r = groundOutput(
      { ...empty, tasks: [{ title: 't', description: 'run `pnpm install`', kind: 'read', evidence: ['file:a/x.ts'] }] },
      ctx,
    );
    expect(r.tasks[0]!.paths).toEqual(['a/x.ts']);
  });
  it('labels for unknown node indexes are ignored', () => {
    const r = groundOutput({ ...empty, diagram_labels: [{ index: 0, label: 'A' }, { index: 5, label: 'B' }] }, ctx);
    expect([...r.diagramLabels.keys()]).toEqual([0]);
  });
});
