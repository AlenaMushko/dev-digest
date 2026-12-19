import type {
  AgentColumnStatus,
  ConflictReason,
  FindingGroup,
  FindingRecord,
  GroupTake,
  Severity,
} from '@devdigest/shared';
import { JACCARD_THRESHOLD, MIN_TITLE_TOKEN_LENGTH, TITLE_STOP_WORDS } from '../constants.js';

/**
 * Deterministic cross-agent grouping of findings (spec "Findings grouping and
 * conflict semantics", items 1-13). Pure: no I/O, no clock, no randomness, and
 * the input findings are only read, never changed.
 */

type RunInput = {
  run_id: string;
  agent_id: string | null;
  agent_name: string | null;
  status: AgentColumnStatus;
  findings: FindingRecord[];
};

/** Item 2: `\` → `/`, drop leading `./` segments, collapse `//`, drop one leading `/`. */
export function normalizePath(p: string): string | null {
  let s = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  if (s.startsWith('/')) s = s.slice(1);
  if (s === '' || s === '.' || /^[A-Za-z]:/.test(s)) return null;
  if (s.split('/').includes('..')) return null;
  return s;
}

/** Item 6: lower-cased letter/digit tokens, minus short tokens and stop-words. */
export function titleTokens(t: string): Set<string> {
  const out = new Set<string>();
  for (const tok of t.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (tok.length >= MIN_TITLE_TOKEN_LENGTH && !TITLE_STOP_WORDS.has(tok)) out.add(tok);
  }
  return out;
}

/** Item 7: Jaccard of the token sets; null ("no match") when either set is empty. */
export function titleSimilarity(a: string, b: string): number | null {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (ta.size === 0 || tb.size === 0) return null;
  let shared = 0;
  for (const tok of ta) if (tb.has(tok)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/** Item 3. */
function validRange(f: FindingRecord): boolean {
  return Number.isInteger(f.start_line) && Number.isInteger(f.end_line) && f.start_line >= 1 && f.end_line >= f.start_line;
}

/** A groupable finding with its derived, comparison-ready fields. */
type Item = {
  f: FindingRecord;
  path: string;
  tokens: Set<string>;
  runPos: number;
  runId: string;
};

const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 0, WARNING: 1, SUGGESTION: 2 };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sortItems(a: Item, b: Item): number {
  return (
    cmp(a.path, b.path) ||
    a.f.start_line - b.f.start_line ||
    a.f.end_line - b.f.end_line ||
    a.runPos - b.runPos ||
    cmp(a.f.id, b.f.id)
  );
}

/** Items 5-8: same path, overlapping ranges, title Jaccard ≥ threshold. */
function matches(a: Item, b: Item): boolean {
  if (a.path !== b.path) return false;
  if (!(a.f.start_line <= b.f.end_line && b.f.start_line <= a.f.end_line)) return false;
  if (a.tokens.size === 0 || b.tokens.size === 0) return false;
  let shared = 0;
  for (const tok of a.tokens) if (b.tokens.has(tok)) shared++;
  return shared / (a.tokens.size + b.tokens.size - shared) >= JACCARD_THRESHOLD;
}

/** Highest severity first, then earliest in sort order (items 10, 11). `items` is in sort order. */
function representative(items: Item[]): Item {
  let best = items[0]!;
  for (const it of items) if (SEVERITY_RANK[it.f.severity] < SEVERITY_RANK[best.f.severity]) best = it;
  return best;
}

const KIND_RANK = { conflict: 0, coverage_gap: 1, agreement: 2 } as const;

export function groupFindings(input: { runs: RunInput[] }): {
  groups: FindingGroup[];
  ungrouped_finding_ids: string[];
} {
  const items: Item[] = [];
  const ungrouped: string[] = [];
  input.runs.forEach((run, runPos) => {
    if (run.status !== 'done') return;
    for (const f of run.findings) {
      const path = normalizePath(f.file);
      if (path === null || !validRange(f)) ungrouped.push(f.id);
      else items.push({ f, path, tokens: titleTokens(f.title), runPos, runId: run.run_id });
    }
  });
  items.sort(sortItems);

  // Greedy complete-link (item 9): earliest group in which the item matches every member.
  const members: Item[][] = [];
  for (const it of items) {
    const home = members.find((g) => g.every((m) => matches(m, it)));
    if (home) home.push(it);
    else members.push([it]);
  }

  const groups = members.map((g): FindingGroup => {
    const takes: GroupTake[] = input.runs.map((run) => {
      const own = g.filter((it) => it.runId === run.run_id);
      const base = { run_id: run.run_id, agent_id: run.agent_id, agent_name: run.agent_name };
      if (own.length > 0) {
        const rep = representative(own).f;
        return { ...base, state: 'flagged', severity: rep.severity, category: rep.category, finding_ids: own.map((it) => it.f.id) };
      }
      const state = run.status === 'done' ? 'did_not_flag' : run.status === 'queued' || run.status === 'running' ? 'pending' : run.status;
      return { ...base, state, severity: null, category: null, finding_ids: [] };
    });

    const flagged = takes.filter((t) => t.state === 'flagged');
    const reasons: ConflictReason[] = [];
    if (flagged.length >= 2) {
      if (new Set(flagged.map((t) => t.severity)).size > 1) reasons.push('severity');
      if (new Set(flagged.map((t) => t.category)).size > 1) reasons.push('category');
    }
    const kind: FindingGroup['kind'] =
      reasons.length > 0
        ? 'conflict'
        : flagged.length >= 1 && takes.some((t) => t.state === 'did_not_flag')
          ? 'coverage_gap'
          : 'agreement';

    const first = g[0]!;
    return {
      id: first.f.id,
      file: first.path,
      start_line: Math.min(...g.map((it) => it.f.start_line)),
      end_line: Math.max(...g.map((it) => it.f.end_line)),
      title: representative(g).f.title,
      kind,
      conflict_reasons: reasons,
      pending: takes.some((t) => t.state === 'pending'),
      takes,
    };
  });

  // Item 13: conflicts, then coverage gaps, then agreements; path, start line, id within a kind.
  groups.sort(
    (a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || cmp(a.file, b.file) || a.start_line - b.start_line || cmp(a.id, b.id),
  );
  return { groups, ungrouped_finding_ids: ungrouped.sort(cmp) };
}
