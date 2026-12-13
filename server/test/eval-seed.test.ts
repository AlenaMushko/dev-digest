import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EvalCaseInput } from '@devdigest/shared';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { redactText } from '../src/modules/_shared/redact.js';
import { validateCase } from '../src/modules/eval/domain/case-validation.js';

/**
 * AC-43: the curated Security Reviewer gold set. Fixtures live in `src/db/eval-fixtures.ts`
 * (`SECURITY_REVIEWER_EVAL_CASES`, data only) and are consumed by the seed and by this test.
 */

const FIXTURES = join(__dirname, '../src/db/eval-fixtures.ts');

async function load() {
  // fail with an assertion, not an import error, while the module is missing
  expect(existsSync(FIXTURES)).toBe(true);
  const mod = (await import('../src/db/eval-fixtures.js')) as {
    SECURITY_REVIEWER_EVAL_CASES: Array<Record<string, unknown> & { name: string; input_diff: string }>;
  };
  return mod.SECURITY_REVIEWER_EVAL_CASES;
}

describe('AC-43 curated Security Reviewer cases', () => {
  it('AC-43 ships at least 8 cases with unique names', async () => {
    const cases = await load();
    // the minimum size of the gold set
    expect(cases.length).toBeGreaterThanOrEqual(8);
    // names are the idempotency key of the seed, so they must be unique
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  it('AC-43 every case is a valid EvalCaseInput that passes AC-5 and AC-47 validation', async () => {
    for (const c of await load()) {
      const parsed = EvalCaseInput.safeParse(c);
      // contract-valid
      expect({ name: c.name, ok: parsed.success }).toEqual({ name: c.name, ok: true });
      const verdict = validateCase(parsed.data!, parseUnifiedDiff(parsed.data!.input_diff));
      // expectations lie in the diff and do not contradict each other
      expect({ name: c.name, ok: verdict.ok }).toEqual({ name: c.name, ok: true });
    }
  });

  it('AC-43 redaction leaves every diff, file and meta text unchanged (synthetic secrets only)', async () => {
    for (const c of await load()) {
      const texts = [
        String(c.input_diff),
        ...((c.input_files as { content: string }[] | null) ?? []).map((f) => f.content),
        ...Object.values((c.input_meta as Record<string, unknown> | null) ?? {}).filter((v): v is string => typeof v === 'string'),
      ];
      for (const text of texts) {
        // masking would change the text, and a changed fixture is not the fixture we reviewed
        expect({ name: c.name, same: redactText(text).text === text }).toEqual({ name: c.name, same: true });
      }
    }
  });

  it('AC-43 covers a secret, an SSRF sink, a missing header, a clean diff, a must_not_flag case and a multi-file diff', async () => {
    const cases = await load();
    const blob = (c: (typeof cases)[number]) =>
      `${c.name} ${JSON.stringify(c.expected_output)} ${c.notes ?? ''}`.toLowerCase();
    // a hard-coded secret
    expect(cases.some((c) => /secret|key|credential|token/.test(blob(c)))).toBe(true);
    // an SSRF / untrusted-input sink
    expect(cases.some((c) => /ssrf|untrusted|webhook/.test(blob(c)))).toBe(true);
    // a missing-header bug
    expect(cases.some((c) => /header|retry-after/.test(blob(c)))).toBe(true);
    // a clean diff: an empty expectation list
    expect(cases.some((c) => Array.isArray(c.expected_output) && c.expected_output.length === 0)).toBe(true);
    // a must_not_flag case
    expect(
      cases.some((c) => (c.expected_output as { expect?: string }[]).some((e) => e.expect === 'must_not_flag')),
    ).toBe(true);
    // a diff that touches more than one file
    expect(cases.some((c) => parseUnifiedDiff(c.input_diff).files.length >= 2)).toBe(true);
  });
});
