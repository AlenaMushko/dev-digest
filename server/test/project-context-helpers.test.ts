import { describe, it, expect } from 'vitest';
import { buildExcerpt, docType, validateAttachPath } from '../src/modules/project-context/helpers.js';

describe('project-context helpers', () => {
  it('docType falls back to other for a root file', () => {
    expect(docType('a.md')).toBe('other');
  });
  it('buildExcerpt without a heading returns the first paragraph', () => {
    expect(buildExcerpt('just text\n\nmore')).toBe('just text');
  });
  it('buildExcerpt of empty text is empty', () => {
    expect(buildExcerpt('')).toBe('');
  });
  it('validateAttachPath keeps spaces and dots verbatim', () => {
    expect(validateAttachPath('docs/a.b c.md')).toBe(true);
    expect(validateAttachPath('docs/..a.md')).toBe(true);
  });
});
