import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { validateCase } from '../src/modules/eval/domain/case-validation.js';
import { redactCase } from '../src/modules/eval/domain/redact-case.js';

const D = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,2 @@', ' a', '+b'].join('\n');
const base = { name: 'n', input_diff: D, input_files: null, input_meta: null, expected_output: [] };

describe('validation / redaction internals', () => {
  it('rejects a name over 120 chars as too_large', () => {
    expect(validateCase({ ...base, name: 'n'.repeat(121) }, parseUnifiedDiff(D))).toMatchObject({ code: 'too_large' });
  });
  it('redacts string values of extra input_meta keys and leaves non-strings', () => {
    const { value } = redactCase({ input_diff: '', input_files: null, input_meta: { pr_title: 't', n: 3 } });
    expect(value.input_meta).toEqual({ pr_title: 't', n: 3 });
  });

  it('H-2: an extreme end_line is validated by interval overlap, never iterated', () => {
    const t0 = performance.now();
    const r = validateCase(
      { ...base, expected_output: [{ expect: 'must_find', file: 'x.ts', start_line: 2, end_line: Number.MAX_SAFE_INTEGER }] },
      parseUnifiedDiff(D),
    );
    expect(r.ok).toBe(true);
    const out = validateCase(
      { ...base, expected_output: [{ expect: 'must_find', file: 'x.ts', start_line: 5, end_line: Number.MAX_SAFE_INTEGER }] },
      parseUnifiedDiff(D),
    );
    expect(out).toMatchObject({ ok: false, code: 'expectation_outside_diff', index: 0 });
    expect(performance.now() - t0).toBeLessThan(200);
  });
  it('H-2: a hunk header claiming a huge newLines without body lines is not expanded', () => {
    const huge = ['--- a/x.ts', '+++ b/x.ts', '@@ -1 +1,999999999 @@'].join('\n');
    const t0 = performance.now();
    const r = validateCase(
      { ...base, input_diff: huge, expected_output: [{ expect: 'must_find', file: 'x.ts', start_line: 1 }] },
      parseUnifiedDiff(huge),
    );
    expect(r).toMatchObject({ ok: true });
    expect(performance.now() - t0).toBeLessThan(200);
  });
  it('H-2: non-contiguous hunk lines keep exact coverage (a gap is outside the diff)', () => {
    const d = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,2 @@', ' a', '+b', '@@ -50,1 +60,1 @@', '+z'].join('\n');
    const at = (n: number) => validateCase({ ...base, input_diff: d, expected_output: [{ expect: 'must_find', file: 'x.ts', start_line: n }] }, parseUnifiedDiff(d));
    expect(at(2).ok).toBe(true);
    expect(at(60).ok).toBe(true);
    expect(at(30)).toMatchObject({ ok: false, code: 'expectation_outside_diff' });
  });
});
