import type { EvalInputFile, EvalInputMeta, Expectation } from '@devdigest/shared';
import { redactText, type RedactionCounts } from '../../_shared/redact.js';

/** In-place secret masking over every text of a case (AC-48). Reuses the shared `redactText`. */

export interface RedactableCase {
  input_diff: string;
  input_files: EvalInputFile[] | null;
  input_meta: EvalInputMeta | null;
  expected_output?: Expectation[];
}

const lines = (s: string): number => s.split('\n').length;

export function redactCase<T extends RedactableCase>(c: T): { value: T; redactions: RedactionCounts } {
  const redactions: RedactionCounts = {};
  const mask = (text: string): string => {
    const r = redactText(text);
    if (lines(r.text) !== lines(text)) throw new Error('redaction changed the line count');
    for (const [cls, n] of Object.entries(r.counts)) redactions[cls] = (redactions[cls] ?? 0) + n;
    return r.text;
  };

  const meta = c.input_meta
    ? (Object.fromEntries(
        Object.entries(c.input_meta).map(([k, v]) => [k, typeof v === 'string' ? mask(v) : v]),
      ) as EvalInputMeta)
    : c.input_meta;

  const value: T = {
    ...c,
    input_diff: mask(c.input_diff),
    input_files: c.input_files ? c.input_files.map((f) => ({ ...f, content: mask(f.content) })) : c.input_files,
    input_meta: meta,
    ...(c.expected_output
      ? {
          expected_output: c.expected_output.map((e) =>
            e.title === undefined ? e : { ...e, title: mask(e.title) },
          ),
        }
      : {}),
  };
  return { value, redactions };
}
