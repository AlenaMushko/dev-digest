import { parse } from 'yaml';

export type WorkflowValidation = { ok: true } | { ok: false; reason: string };

const MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 64;

/** True when any key or string value anywhere equals `needle` (depth-bounded). */
function mentions(node: unknown, needle: string, depth = 0): boolean | 'too_deep' {
  if (depth > MAX_DEPTH) return 'too_deep';
  if (node === needle) return true;
  if (Array.isArray(node)) {
    for (const x of node) {
      const r = mentions(x, needle, depth + 1);
      if (r) return r;
    }
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === needle) return true;
      const r = mentions(v, needle, depth + 1);
      if (r) return r;
    }
  }
  return false;
}

const hasPullRequest = (on: unknown): boolean =>
  on === 'pull_request' ||
  (Array.isArray(on) && on.includes('pull_request')) ||
  (!!on && typeof on === 'object' && !Array.isArray(on) && Object.hasOwn(on, 'pull_request'));

/** AC-33: <= 64 KiB, YAML mapping, has `on.pull_request`, no `pull_request_target`. */
export function validateWorkflow(text: string): WorkflowValidation {
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES) return { ok: false, reason: 'workflow is larger than 64 KiB' };
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    return { ok: false, reason: `invalid YAML: ${e instanceof Error ? e.message.split('\n')[0] : 'parse error'}` };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, reason: 'workflow must be a YAML mapping' };
  const target = mentions(doc, 'pull_request_target');
  if (target === 'too_deep') return { ok: false, reason: 'workflow is nested too deeply' };
  if (target) return { ok: false, reason: 'pull_request_target is not allowed' };
  if (!hasPullRequest((doc as Record<string, unknown>).on)) return { ok: false, reason: 'workflow must trigger on pull_request' };
  return { ok: true };
}
