import { describe, it, expect } from 'vitest';
import type { Expectation } from '@devdigest/shared';
import { redactCase, type RedactableCase } from '../src/modules/eval/domain/redact-case.js';

/**
 * AC-48: the shared `redactText` runs over diff, file contents, PR meta and
 * expectation text, in place, without changing line counts. Synthetic secrets
 * are assembled from fragments so no secret scanner flags this file.
 */

const SECRETS: Record<string, string> = {
  pem: '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  sk: 'sk_' + 'live_' + 'a1b2c3d4e5f6'.repeat(2),
  aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
  github: 'ghp_' + 'abcd1234'.repeat(3),
  slack: 'xox' + 'b-1234567890-abcdefghij',
  google: 'AIza' + 'Sy' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlMTIz',
  url_userinfo: 'https://deploy:' + 'hunter2pass' + '@internal.example.com/repo',
  assignment: 'password = ' + 'correcthorse99',
  entropy: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
};

const lineCount = (s: string) => s.split('\n').length;
const base = (over: Partial<RedactableCase> = {}): RedactableCase => ({
  input_diff: '',
  input_files: null,
  input_meta: null,
  ...over,
});

describe('AC-48 redaction of case text', () => {
  it.each(Object.keys(SECRETS))('AC-48 masks a %s secret in the diff in place and keeps the line count', (cls) => {
    const diff = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,2 @@', ' const a = 1;', `+const k = "${SECRETS[cls]}";`].join('\n');
    const { value, redactions } = redactCase(base({ input_diff: diff }));
    // the secret value is gone
    expect(value.input_diff.includes(SECRETS[cls]!)).toBe(false);
    // a marker took its place
    expect(value.input_diff).toContain('[REDACTED]');
    // the number of lines is unchanged, so hunk line numbers stay valid
    expect(lineCount(value.input_diff)).toBe(lineCount(diff));
    // the class is counted at least once
    expect(redactions[cls]).toBeGreaterThanOrEqual(1);
  });

  it('AC-48 leaves lines without secrets byte-for-byte unchanged', () => {
    const diff = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,2 @@', ' const a = 1;', `+const k = "${SECRETS.sk}";`].join('\n');
    const { value } = redactCase(base({ input_diff: diff }));
    // every line but the last is identical
    expect(value.input_diff.split('\n').slice(0, 4)).toEqual(diff.split('\n').slice(0, 4));
  });

  it('AC-48 masks secrets in every input_files content but not in the paths', () => {
    const { value, redactions } = redactCase(
      base({
        input_files: [
          { path: 'config/prod.env', content: `STRIPE=${SECRETS.sk}\nOK=1` },
          { path: 'notes.txt', content: 'nothing here' },
        ],
      }),
    );
    // the secret is masked inside the first file
    expect(value.input_files![0]!.content.includes(SECRETS.sk!)).toBe(false);
    // the file path is untouched
    expect(value.input_files!.map((f) => f.path)).toEqual(['config/prod.env', 'notes.txt']);
    // the clean file is unchanged
    expect(value.input_files![1]!.content).toBe('nothing here');
    // the count is reported
    expect(redactions.sk).toBe(1);
  });

  it('AC-48 masks secrets in the PR title and body of input_meta', () => {
    const { value } = redactCase(
      base({ input_meta: { pr_title: `fix ${SECRETS.github}`, pr_body: `see ${SECRETS.aws}\nsecond line` } }),
    );
    // the title is masked
    expect(String(value.input_meta!.pr_title).includes(SECRETS.github!)).toBe(false);
    // the body is masked and keeps both lines
    expect(String(value.input_meta!.pr_body).includes(SECRETS.aws!)).toBe(false);
    expect(lineCount(String(value.input_meta!.pr_body))).toBe(2);
  });

  it('AC-48 masks secrets in the free text of expectations', () => {
    const expected: Expectation[] = [
      { expect: 'must_find', file: 'x.ts', start_line: 1, title: `leaks ${SECRETS.sk}` },
    ];
    const { value } = redactCase(base({ expected_output: expected }));
    // the expectation title no longer holds the secret
    expect(value.expected_output![0]!.title!.includes(SECRETS.sk!)).toBe(false);
    // file and lines are untouched
    expect(value.expected_output![0]).toMatchObject({ file: 'x.ts', start_line: 1 });
  });

  it('AC-48 adds up counts per class across diff, files and meta', () => {
    const { redactions } = redactCase(
      base({
        input_diff: `+a ${SECRETS.sk}\n+b ${SECRETS.sk}`,
        input_files: [{ path: 'f', content: SECRETS.sk! }],
        input_meta: { pr_body: SECRETS.aws },
      }),
    );
    // three sk secrets in total
    expect(redactions.sk).toBe(3);
    // one aws secret
    expect(redactions.aws).toBe(1);
  });

  it('AC-48 is idempotent: a second pass changes nothing and counts nothing', () => {
    const first = redactCase(base({ input_diff: `+x ${SECRETS.sk}`, input_files: [{ path: 'f', content: SECRETS.github! }] }));
    const second = redactCase(first.value);
    // text is stable
    expect(second.value).toEqual(first.value);
    // nothing new was masked
    expect(Object.values(second.redactions).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('AC-48 reports no redactions for clean text', () => {
    const { value, redactions } = redactCase(base({ input_diff: '+const a = 1;', input_meta: { pr_title: 'tidy' } }));
    // text is returned as it was
    expect(value.input_diff).toBe('+const a = 1;');
    // an empty counts object
    expect(Object.values(redactions).reduce((a, b) => a + b, 0)).toBe(0);
  });
});
