import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverDocuments, FsDocumentSource } from '../src/adapters/docs/fs-document-source.js';
import { buildExcerpt, docType, validateAttachPath } from '../src/modules/project-context/helpers.js';

vi.mock('js-tiktoken', () => ({
  getEncoding: () => {
    throw new Error('encoder unavailable');
  },
}));

describe('discoverDocuments', () => {
  let base: string;
  let clone: string;
  const put = async (rel: string, body = '# T\n') => {
    await mkdir(join(clone, rel, '..'), { recursive: true });
    await writeFile(join(clone, rel), body);
  };

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'dd-disc-'));
    clone = join(base, 'clone');
    await mkdir(clone, { recursive: true });
    await put('.devdigest/specs/public-api.md');
    await put('specs/b.md');
    await put('docs/guide/a.md');
    await put('insights/i.md');
    await put('src/docs/nested.md');
    await put('README.md');
    await put('docs/notes.txt');
    await put('node_modules/x/docs/a.md');
    await put('dist/docs/a.md');
    await put('build/docs/a.md');
    await put('coverage/docs/a.md');
    await put('.next/docs/a.md');
    await put('out/docs/a.md');
    await put('vendor/docs/a.md');
    await put('.git/docs/a.md');
    await put('docs/big.md', 'x'.repeat(70000));
    await mkdir(join(base, 'outside-docs'), { recursive: true });
    await writeFile(join(base, 'outside-docs', 'leak.md'), '# leak');
    await symlink(join(base, 'outside-docs'), join(clone, 'specs', 'linked'));
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('AC-2 lists docs inside dot-directories and never under excluded directories', async () => {
    const paths = (await discoverDocuments(clone)).map((d) => d.path);
    expect(paths).toContain('.devdigest/specs/public-api.md');
    expect(paths.filter((p) => /^(node_modules|dist|build|coverage|\.next|out|vendor|\.git)\//.test(p))).toEqual([]);
    expect(paths).not.toContain('README.md');
    expect(paths).not.toContain('docs/notes.txt');
  });

  it('AC-2 returns sorted, /-separated paths with sizes, matching nested doc dirs and ignoring symlinked dirs', async () => {
    const found = await discoverDocuments(clone);
    const paths = found.map((d) => d.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toContain('docs/guide/a.md');
    expect(paths).toContain('src/docs/nested.md');
    expect(paths.some((p) => p.includes('linked') || p.includes('leak'))).toBe(false);
    expect(found.find((d) => d.path === 'specs/b.md')?.size).toBe(4);
  });

  it('AC-1 EC-9 reports the size of a document above 64 KiB so it can be flagged too_large', async () => {
    const big = (await discoverDocuments(clone)).find((d) => d.path === 'docs/big.md');
    expect(big?.size).toBe(70000);
  });

  it('AC-22 a content change yields new text and a new count; encoder failure falls back to chars/4', async () => {
    const { TiktokenTokenizer } = await import('../src/adapters/tokenizer/index.js');
    const src = new FsDocumentSource();
    await put('docs/live.md', 'abcd');
    const first = await src.readText(clone, 'docs/live.md', { maxBytes: 65536 });
    await put('docs/live.md', 'abcdefghijklmnop');
    const second = await src.readText(clone, 'docs/live.md', { maxBytes: 65536 });
    expect(first).toEqual({ ok: true, text: 'abcd' });
    expect(second).toEqual({ ok: true, text: 'abcdefghijklmnop' });
    const tk = new TiktokenTokenizer();
    expect(tk.count('abcd')).toBe(1);
    expect(tk.count('abcdefghijklmnop')).toBe(4);
  });
});

describe('docType', () => {
  it('AC-2 uses the nearest ancestor dir among specs, docs, insights, else other', () => {
    expect(docType('specs/a.md')).toBe('specs');
    expect(docType('.devdigest/specs/a.md')).toBe('specs');
    expect(docType('docs/specs/a.md')).toBe('specs');
    expect(docType('specs/docs/a.md')).toBe('docs');
    expect(docType('a/insights/b/c.md')).toBe('insights');
    expect(docType('other/a.md')).toBe('other');
  });
});

describe('buildExcerpt', () => {
  it('AC-11 returns the first heading plus the first non-empty paragraph', () => {
    const md = '\n# Title here\n\n\nFirst paragraph\nline two.\n\nSecond paragraph.\n';
    expect(buildExcerpt(md)).toBe('Title here\nFirst paragraph\nline two.');
  });

  it('AC-11 cuts to 300 characters', () => {
    const out = buildExcerpt('# H\n\n' + 'y'.repeat(1000));
    expect(out.length).toBe(300);
    expect(out.startsWith('H\n')).toBe(true);
  });
});

describe('validateAttachPath', () => {
  it('AC-41 accepts a relative .md path', () => {
    expect(validateAttachPath('specs/a.md')).toBe(true);
    expect(validateAttachPath('.devdigest/specs/a b.md')).toBe(true);
  });

  it('AC-41 rejects absolute, drive-letter, .., NUL, backslash and non-.md paths', () => {
    for (const p of ['/specs/a.md', 'C:/specs/a.md', 'specs/../a.md', '../a.md', 'specs/a\0.md', 'specs\\a.md', 'specs/a.txt', 'specs/a', '']) {
      expect(validateAttachPath(p), p).toBe(false);
    }
  });
});
