import { describe, it, expect } from 'vitest';
import { validateWorkflow } from './validate-workflow.js';

const OK = `name: DevDigest review
on:
  pull_request:
    types: [opened, synchronize]
jobs:
  review:
    runs-on: ubuntu-24.04
    steps:
      - run: echo hi
`;

describe('validateWorkflow (AC-33)', () => {
  it('AC-33: accepts a YAML mapping with on.pull_request', () => {
    expect(validateWorkflow(OK)).toEqual({ ok: true });
  });

  it('AC-33: rejects text larger than 64 KiB', () => {
    const r = validateWorkflow(OK + '# ' + 'x'.repeat(64 * 1024));
    expect(r.ok).toBe(false);
  });

  it('AC-33: accepts text of exactly 64 KiB (boundary)', () => {
    const pad = 64 * 1024 - OK.length - 2;
    expect(validateWorkflow(OK + '#' + 'x'.repeat(pad) + '\n')).toEqual({ ok: true });
  });

  it('AC-33: rejects YAML that is not a mapping', () => {
    for (const text of ['- a\n- b\n', 'just a string\n', '42\n', '']) {
      expect(validateWorkflow(text).ok).toBe(false);
    }
  });

  it('AC-33: rejects invalid YAML with a reason', () => {
    const r = validateWorkflow('on: [unclosed\n');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(0);
  });

  it('AC-33: rejects a workflow without on.pull_request', () => {
    expect(validateWorkflow('on:\n  push:\n    branches: [main]\njobs: {}\n').ok).toBe(false);
  });

  it('AC-33: rejects pull_request_target in any position', () => {
    const t = OK.replace('on:\n  pull_request:', 'on:\n  pull_request_target:\n    types: [opened]\n  pull_request:');
    expect(validateWorkflow(t).ok).toBe(false);
    expect(validateWorkflow(OK.replace('on:', 'on: # pull_request_target')).ok).toBe(true); // a comment is not a trigger
  });

  it('AC-33: survives pathologically deep nesting without throwing (RangeError guard)', () => {
    const deep = 'on:\n  pull_request: {}\nx: ' + '['.repeat(20000) + ']'.repeat(20000) + '\n';
    expect(() => validateWorkflow(deep)).not.toThrow();
    expect(validateWorkflow(deep).ok).toBe(false);
  });
});
