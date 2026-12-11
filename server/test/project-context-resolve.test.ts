import { describe, it, expect } from 'vitest';
import { resolveEffectiveSet } from '../src/modules/project-context/resolve.js';

describe('resolveEffectiveSet', () => {
  it('AC-24 agent docs by order first, then each skill in given order with docs by order', () => {
    const out = resolveEffectiveSet(
      [
        { path: 'b.md', order: 1 },
        { path: 'a.md', order: 0 },
      ],
      [
        { skillId: 's1', name: 'Alpha', docs: [{ path: 's1-2.md', order: 1 }, { path: 's1-1.md', order: 0 }] },
        { skillId: 's2', name: 'Beta', docs: [{ path: 's2.md', order: 0 }] },
      ],
    );
    expect(out).toEqual([
      { path: 'a.md', origin: 'agent', skillId: null },
      { path: 'b.md', origin: 'agent', skillId: null },
      { path: 's1-1.md', origin: 'Alpha', skillId: 's1' },
      { path: 's1-2.md', origin: 'Alpha', skillId: 's1' },
      { path: 's2.md', origin: 'Beta', skillId: 's2' },
    ]);
  });

  it('AC-24 returns an empty set for no attachments', () => {
    expect(resolveEffectiveSet([], [])).toEqual([]);
    expect(resolveEffectiveSet([], [{ skillId: 's', name: 'S', docs: [] }])).toEqual([]);
  });

  it('EC-1 AC-16 a path on the agent and a skill appears once at the agent position', () => {
    const out = resolveEffectiveSet(
      [{ path: 'x.md', order: 0 }],
      [{ skillId: 's1', name: 'Alpha', docs: [{ path: 'y.md', order: 0 }, { path: 'x.md', order: 1 }] }],
    );
    expect(out).toEqual([
      { path: 'x.md', origin: 'agent', skillId: null },
      { path: 'y.md', origin: 'Alpha', skillId: 's1' },
    ]);
  });

  it('EC-2 AC-16 a path on two skills is included once, via the first skill', () => {
    const out = resolveEffectiveSet(
      [],
      [
        { skillId: 's1', name: 'First', docs: [{ path: 'z.md', order: 0 }] },
        { skillId: 's2', name: 'Second', docs: [{ path: 'z.md', order: 0 }, { path: 'w.md', order: 1 }] },
      ],
    );
    expect(out).toEqual([
      { path: 'z.md', origin: 'First', skillId: 's1' },
      { path: 'w.md', origin: 'Second', skillId: 's2' },
    ]);
  });
});
