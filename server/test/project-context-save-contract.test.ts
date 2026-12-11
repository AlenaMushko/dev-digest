import { describe, it, expect } from 'vitest';
import { SpecFile, SaveContextDocumentInput } from '@devdigest/shared';

const HASH = 'a'.repeat(64);
const DOC = { path: 'docs/a.md', type: 'docs', size: 3, tokens: 1, too_large: false, excerpt: 'x' };

describe('SpecFile.content_hash contract', () => {
  it('AC-21 accepts a 64-char lowercase hex hash alongside content', () => {
    const r = SpecFile.safeParse({ ...DOC, content: 'abc', content_hash: HASH });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.content_hash).toBe(HASH);
  });

  it('AC-21 accepts null (content: null) and an omitted content_hash', () => {
    const asNull = SpecFile.safeParse({ ...DOC, content: null, content_hash: null });
    expect(asNull.success).toBe(true);
    if (asNull.success) expect(asNull.data.content_hash).toBeNull();
    expect(SpecFile.safeParse(DOC).success).toBe(true);
  });

  it('AC-21 rejects an uppercase, short or non-hex hash', () => {
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), '']) {
      expect(SpecFile.safeParse({ ...DOC, content: 'abc', content_hash: bad }).success).toBe(false);
    }
  });
});

describe('SaveContextDocumentInput contract', () => {
  const OK = { path: 'docs/a.md', content: '# hi', expected_hash: HASH };

  it('AC-22 accepts a body with path, content and expected_hash, including empty content', () => {
    expect(SaveContextDocumentInput.safeParse(OK).success).toBe(true);
    expect(SaveContextDocumentInput.safeParse({ ...OK, content: '' }).success).toBe(true);
  });

  it('AC-22 rejects a missing expected_hash, a malformed hash and a non-string content', () => {
    const { expected_hash: _omit, ...noHash } = OK;
    expect(SaveContextDocumentInput.safeParse(noHash).success).toBe(false);
    expect(SaveContextDocumentInput.safeParse({ ...OK, expected_hash: 'ABC' }).success).toBe(false);
    // an empty path is a service-level 400 (AC-26), so the schema accepts it
    expect(SaveContextDocumentInput.safeParse({ ...OK, path: '' }).success).toBe(true);
    expect(SaveContextDocumentInput.safeParse({ ...OK, content: 5 }).success).toBe(false);
    expect(SaveContextDocumentInput.safeParse({ ...OK, path: 'a/'.repeat(600) }).success).toBe(false);
  });
});
