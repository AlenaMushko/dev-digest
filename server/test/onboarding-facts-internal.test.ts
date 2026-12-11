import { describe, it, expect } from 'vitest';
import { buildFacts } from '../src/modules/onboarding/domain/facts.js';

const base = { ranked: [], edges: [], endpointFacts: [], topDirs: [] };

describe('facts parsers', () => {
  it('parses compose services only directly under services:', () => {
    const f = buildFacts({
      ...base,
      manifests: [{ path: 'compose.yml', text: 'name: x\nservices:\n  web:\n    image: a\n    ports:\n      - 1\n  db:\n    image: b\nvolumes:\n  data:\n' }],
    });
    expect(f.composeServices).toEqual(['db', 'web']);
  });

  it('parses makefile plain targets, skipping := , dot targets and pattern lines', () => {
    const f = buildFacts({
      ...base,
      manifests: [{ path: 'Makefile', text: 'X := 1\n.PHONY: a\nbuild:\n\tx\na b: c\ntest: build\n' }],
    });
    expect(f.makeTargets).toEqual(['build', 'test']);
  });

  it('redacts secrets in manifest text before they reach facts', () => {
    const f = buildFacts({
      ...base,
      manifests: [{ path: 'package.json', text: '{"scripts":{"x":"curl sk-live_abcdefghijklmnopqrstuvwxyz"}}' }],
    });
    expect(JSON.stringify(f.scripts)).not.toContain('abcdefghijklmnopqrstuvwxyz');
  });

  it('malformed package.json does not throw', () => {
    expect(() => buildFacts({ ...base, manifests: [{ path: 'package.json', text: '{nope' }] })).not.toThrow();
  });
});
