import { REDACTED } from '../constants.js';
import type { OnboardingLlmOutput } from '../llm-schema.js';
import type { Candidate, DroppedCounts, GroundedOutput, GroundingContext, RedactionCounts } from '../types.js';
import { factValues } from './facts.js';
import { addCounts, redactText } from './redact.js';

/**
 * Validates the model output against the closed vocabulary and the facts,
 * redacts every output string and counts every drop (AC-15..AC-19, AC-60,
 * AC-64). Pure and deterministic: no I/O, no clock.
 */
const MAX_TASKS = 5;
const MAX_STATEMENT = 200;
const MAX_EXPLANATION = 120;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 240;
const COMMENT_MAX = 80;
const LONG_TOKEN_RE = /\S{20,}/u;
const INLINE_CODE_RE = /`([^`\n]+)`/gu;

/** Inline-code tokens of a text (the contents of single-backtick spans). */
export function inlineCodeTokens(text: string): string[] {
  return [...text.matchAll(INLINE_CODE_RE)].map((m) => m[1]!.trim());
}

function topDirOf(path: string): string {
  const i = path.indexOf('/');
  return i < 0 ? '(root)' : path.slice(0, i);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isSafeComment(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= COMMENT_MAX &&
    !/[\r\n]/u.test(text) &&
    !text.includes('`') &&
    !text.includes('$(') &&
    !text.includes('=') &&
    !LONG_TOKEN_RE.test(text)
  );
}

/** Tokens an explanation of this entry may name: its path, basename, endpoints and direct dir neighbours. */
function entryScope(entry: Candidate, ctx: GroundingContext): Set<string> {
  const scope = new Set<string>([entry.path, basename(entry.path)]);
  for (const e of ctx.facts.endpoints) if (e.file === entry.path) scope.add(e.value);
  const dir = topDirOf(entry.path);
  for (const id of ctx.facts.index.keys()) {
    if (!id.startsWith('edge:')) continue;
    const [from, to] = id.slice('edge:'.length).split('->');
    if (from === undefined || to === undefined) continue;
    if (from === dir) scope.add(to);
    if (to === dir) scope.add(from);
  }
  return scope;
}

export function groundOutput(output: OnboardingLlmOutput, ctx: GroundingContext): GroundedOutput {
  const dropped: DroppedCounts = { paths: 0, tasks: 0, statements: 0, commands: 0, comments: 0, explanations: 0 };
  let redactions: RedactionCounts = {};
  const redact = (text: string): string => {
    const r = redactText(text);
    redactions = addCounts(redactions, r.counts);
    return r.text;
  };

  // Step comments: closed RUN_STEPS ids only, strict shape, a secret drops the comment.
  const stepIds = new Set(ctx.steps.map((s) => s.id));
  const comments = new Map<string, string>();
  for (const c of output.step_comments) {
    const text = redact(c.text);
    const hadSecret = text !== c.text;
    if (!stepIds.has(c.id) || comments.has(c.id) || hadSecret || !isSafeComment(text)) {
      dropped.comments += 1;
      continue;
    }
    comments.set(c.id, text);
  }

  // Explanations: keyed by the section's own candidate ids, scoped inline code.
  const explain = (
    items: { id: string; text: string }[],
    candidates: Candidate[],
  ): Map<string, string> => {
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const result = new Map<string, string>();
    const seen = new Set<string>();
    for (const item of items) {
      const entry = byId.get(item.id);
      if (!entry || seen.has(item.id)) {
        dropped.paths += 1;
        continue;
      }
      seen.add(item.id);
      const text = redact(item.text).slice(0, MAX_EXPLANATION);
      const scope = entryScope(entry, ctx);
      if (inlineCodeTokens(text).some((t) => t !== REDACTED && !scope.has(t))) {
        dropped.explanations += 1;
        continue;
      }
      result.set(item.id, text);
    }
    return result;
  };
  const criticalExplanations = explain(output.critical_explanations, ctx.critical);
  const readingExplanations = explain(output.reading_explanations, ctx.reading);

  // Statements: evidence must exist; code tokens must be values of the statement's own facts.
  const statements: GroundedOutput['statements'] = [];
  for (const s of output.statements) {
    const text = redact(s.text).slice(0, MAX_STATEMENT);
    const own = new Set<string>();
    let ok = true;
    for (const id of s.evidence) {
      const values = factValues(ctx.facts, id);
      if (!values) {
        ok = false;
        break;
      }
      for (const v of values) own.add(v);
    }
    if (ok && s.type === 'data_flow') ok = s.evidence.some((id) => id.startsWith('edge:'));
    if (ok && s.type === 'dependency') ok = s.evidence.some((id) => id.startsWith('dep:'));
    if (ok) ok = inlineCodeTokens(text).every((t) => t === REDACTED || own.has(t));
    if (!ok) {
      dropped.statements += 1;
      continue;
    }
    statements.push({ type: s.type, text, evidence: [...s.evidence] });
  }

  // Tasks: existing evidence, >=1 validated file, only RUN_STEPS commands in code; paths from evidence.
  const commands = new Set(ctx.steps.map((s) => s.command));
  const tasks: GroundedOutput['tasks'] = [];
  for (const t of output.tasks) {
    const title = redact(t.title).slice(0, MAX_TITLE);
    const description = redact(t.description).slice(0, MAX_DESCRIPTION);
    const paths: string[] = [];
    let ok = t.evidence.every((id) => factValues(ctx.facts, id) !== undefined);
    if (ok) {
      for (const id of t.evidence) {
        if (!id.startsWith('file:')) continue;
        const path = id.slice('file:'.length);
        if (ctx.validFiles.has(path) && !paths.includes(path)) paths.push(path);
      }
      ok = paths.length > 0;
    }
    if (ok) {
      const tokens = [...inlineCodeTokens(title), ...inlineCodeTokens(description)];
      ok = tokens.every((tok) => !/\s/u.test(tok) || tok === REDACTED || commands.has(tok));
    }
    if (!ok || tasks.length >= MAX_TASKS) {
      dropped.tasks += 1;
      continue;
    }
    tasks.push({ title, description, kind: t.kind, evidence: [...t.evidence], paths });
  }

  // Diagram labels: known node indexes only; sanitising is the diagram builder's job.
  const diagramLabels = new Map<number, string>();
  for (const l of output.diagram_labels) {
    if (l.index >= ctx.nodeCount || diagramLabels.has(l.index)) continue;
    diagramLabels.set(l.index, redact(l.label));
  }

  return {
    statements,
    criticalExplanations,
    readingExplanations,
    comments,
    tasks,
    diagramLabels,
    dropped,
    redactionsOutput: redactions,
  };
}
