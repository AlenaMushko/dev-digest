import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { ProjectContextService } from '../src/modules/project-context/service.js';
import type { DocumentSource, DocWriteResult, ProjectContextRepository } from '../src/modules/project-context/ports.js';
import { AppError } from '../src/platform/errors.js';

const CLONE = '/abs/secret-clones/acme/widgets';
const PATH = 'docs/a.md';
const ORIGINAL = '# old\n';
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function setup(opts: { write?: (rel: string, bytes: Uint8Array) => Promise<DocWriteResult>; tokens?: (t: string) => number } = {}) {
  let content = ORIGINAL;
  const writeText = vi.fn(async (_root: string, rel: string, bytes: Uint8Array): Promise<DocWriteResult> => {
    if (opts.write) return opts.write(rel, bytes);
    content = Buffer.from(bytes).toString('utf8');
    return { ok: true };
  });
  const docs: DocumentSource = {
    discover: async () => [{ path: PATH, size: Buffer.byteLength(content) }],
    readText: async () => ({ ok: true, text: content }),
    readTextVersioned: async () => ({ ok: true, text: content, hash: sha(content) }),
    writeText,
  };
  const repo = {
    findRepo: async () => ({ id: 'r1', clonePath: CLONE }),
  } as unknown as ProjectContextRepository;
  const service = new ProjectContextService({
    repo,
    docs,
    tokens: { count: opts.tokens ?? ((t: string) => t.length) },
  });
  const info = vi.fn();
  return { service, writeText, info, log: { info } };
}

async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error('expected rejection');
}

const input = (content: string) => ({ path: PATH, content, expected_hash: sha(ORIGINAL) });

describe('ProjectContextService.saveDocument', () => {
  it('AC-30 rejects a lone surrogate with 400 invalid_context_content and writes nothing', async () => {
    const s = setup();
    const err = await failure(s.service.saveDocument('ws', 'r1', input('bad \ud800 text'), s.log));
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('invalid_context_content');
    expect(err.statusCode).toBe(400);
    expect(s.writeText).not.toHaveBeenCalled();
  });

  it('AC-30 rejects a lone low surrogate too, but accepts a well-formed surrogate pair', async () => {
    const s = setup();
    const err = await failure(s.service.saveDocument('ws', 'r1', input('x \udc00'), s.log));
    expect(err.code).toBe('invalid_context_content');
    const ok = await s.service.saveDocument('ws', 'r1', input('ok \u{1F600}'), s.log);
    expect(ok.content).toBe('ok \u{1F600}');
  });

  it('AC-33 maps a write_failed result to 500 context_doc_write_failed with the fixed message', async () => {
    const s = setup({ write: async () => ({ ok: false, reason: 'write_failed' }) });
    const err = await failure(s.service.saveDocument('ws', 'r1', input('new'), s.log));
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('context_doc_write_failed');
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe('Could not save the document');
  });

  it('AC-33 turns a thrown fs error carrying an absolute path into the fixed 500 message', async () => {
    const s = setup({
      write: async () => {
        throw Object.assign(new Error(`ENOSPC: no space left on device, open '${CLONE}/docs/.tmp'`), { code: 'ENOSPC' });
      },
    });
    const err = await failure(s.service.saveDocument('ws', 'r1', input('new'), s.log));
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(500);
    expect(err.code).toBe('context_doc_write_failed');
    expect(err.message).toBe('Could not save the document');
    expect(err.message).not.toContain(CLONE);
  });

  it('AC-33 turns a non-AppError from the token estimator (absolute path in message) into the fixed 500 message', async () => {
    const s = setup({
      tokens: () => {
        throw new Error(`boom at ${CLONE}/docs/a.md`);
      },
    });
    const err = await failure(s.service.saveDocument('ws', 'r1', input('new'), s.log));
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('context_doc_write_failed');
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe('Could not save the document');
  });

  it('AC-34 logs exactly one line on success with repo id, path, byte size and outcome saved', async () => {
    const s = setup();
    const content = 'Привіт secret-body';
    await s.service.saveDocument('ws', 'r1', input(content), s.log);
    expect(s.info).toHaveBeenCalledTimes(1);
    const [obj] = s.info.mock.calls[0]!;
    expect(obj).toMatchObject({ repoId: 'r1', path: PATH, bytes: Buffer.byteLength(content), outcome: 'saved' });
    const dump = JSON.stringify(s.info.mock.calls);
    expect(dump).not.toContain(CLONE);
    expect(dump).not.toContain('secret-body');
  });

  it('AC-34 logs exactly one line on failure with the error code as outcome and no text or absolute path', async () => {
    const s = setup({
      write: async () => {
        throw new Error(`EACCES ${CLONE}/docs/a.md`);
      },
    });
    await failure(s.service.saveDocument('ws', 'r1', input('secret-body'), s.log));
    expect(s.info).toHaveBeenCalledTimes(1);
    const [obj] = s.info.mock.calls[0]!;
    expect(obj).toMatchObject({ repoId: 'r1', path: PATH, bytes: 11, outcome: 'context_doc_write_failed' });
    const dump = JSON.stringify(s.info.mock.calls);
    expect(dump).not.toContain(CLONE);
    expect(dump).not.toContain('secret-body');
  });

  it('AC-34 logs the AppError code as outcome for a validation failure', async () => {
    const s = setup();
    await failure(s.service.saveDocument('ws', 'r1', input('\ud800'), s.log));
    expect(s.info).toHaveBeenCalledTimes(1);
    expect(s.info.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid_context_content' });
  });
});
