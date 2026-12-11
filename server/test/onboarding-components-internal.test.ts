import { describe, it, expect } from 'vitest';
import { majorOfImageTag, majorOfRange } from '../src/modules/onboarding/domain/components.js';
import {
  CLIENT_PRIORITY,
  ENV_PREFIX_RULES,
  FRAMEWORK_RULES,
  IMAGE_RULES,
  KIND_RANK,
  SERVER_PRIORITY,
} from '../src/modules/onboarding/domain/component-rules.js';

describe('majorOfRange', () => {
  it.each([
    ['^10.3.1', '10'],
    ['~18.2', '18'],
    ['>=18 <20', '18'],
    ['v4.1.0', '4'],
    ['18.x', '18'],
    ['workspace:*', null],
    ['latest', null],
    ['*', null],
    ['github:user/repo#main', null],
    ['12345.0.0', null],
  ])('%s -> %j', (range, out) => {
    expect(majorOfRange(range)).toBe(out);
  });
});

describe('majorOfImageTag', () => {
  it.each([
    ['16-alpine', '16'],
    ['16', '16'],
    ['7.2.4', '7'],
    ['latest', null],
    ['"]x', null],
    [null, null],
    ['16x', null],
  ])('%j -> %j', (tag, out) => {
    expect(majorOfImageTag(tag)).toBe(out);
  });
});

describe('rule tables', () => {
  it('every priority entry has a framework rule of the matching kind', () => {
    for (const d of CLIENT_PRIORITY) expect(FRAMEWORK_RULES.get(d)?.kind).toBe('client');
    for (const d of SERVER_PRIORITY) expect(FRAMEWORK_RULES.get(d)?.kind).toBe('server');
  });
  it('every rule kind is one of the nine ranked kinds', () => {
    const kinds = [
      ...[...IMAGE_RULES.values()].map((r) => r.kind),
      ...ENV_PREFIX_RULES.map(([, r]) => r.kind),
    ];
    for (const k of kinds) expect(KIND_RANK).toContain(k);
  });
  it('@nestjs/core is first in the server priority', () => {
    expect(SERVER_PRIORITY[0]).toBe('@nestjs/core');
  });
});
