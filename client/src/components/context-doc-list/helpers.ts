import type { ContextAttachment, SpecFile } from "@devdigest/shared";

/** One row of the document list: a discovered document and/or its effective attachment. */
export interface ContextRow {
  path: string;
  /** File name (last path segment). */
  name: string;
  /** Directory part of the path ("" for a root file). */
  dir: string;
  /** Discovered document; null when an attached path is no longer in the repo. */
  doc: SpecFile | null;
  item: ContextAttachment | null;
  attached: boolean;
  /** Inherited from a skill: shown attached, but not editable here. */
  inherited: boolean;
  /** Name of the skill an inherited row comes from. */
  skillName: string | null;
  /** Index among the agent's own attached rows (null for everything else). */
  ownIndex: number | null;
}

export function splitPath(path: string): { name: string; dir: string } {
  const at = path.lastIndexOf("/");
  return at < 0 ? { name: path, dir: "" } : { name: path.slice(at + 1), dir: path.slice(0, at) };
}

/** Paths attached directly to the owner (not inherited), in order. */
export function ownPathsOf(items: readonly ContextAttachment[]): string[] {
  return items.filter((item) => item.skill_id === null).map((item) => item.path);
}

/**
 * Merge discovered documents with effective items: attached rows first (effective
 * order, one row per path, the owner's own entry wins over an inherited one), then
 * the remaining documents in their given (path) order.
 */
export function buildRows(docs: readonly SpecFile[], items: readonly ContextAttachment[]): ContextRow[] {
  const docByPath = new Map(docs.map((doc) => [doc.path, doc]));
  const chosen = new Map<string, ContextAttachment>();
  for (const item of items) {
    const prev = chosen.get(item.path);
    if (!prev || (prev.skill_id !== null && item.skill_id === null)) chosen.set(item.path, item);
  }
  const ownOrder = ownPathsOf(items);
  const toRow = (path: string, item: ContextAttachment | null): ContextRow => {
    const inherited = item !== null && item.skill_id !== null;
    const ownIndex = ownOrder.indexOf(path);
    return {
      path,
      ...splitPath(path),
      doc: docByPath.get(path) ?? null,
      item,
      attached: item !== null,
      inherited,
      skillName: inherited ? item.origin : null,
      ownIndex: !inherited && ownIndex >= 0 ? ownIndex : null,
    };
  };
  const attached = [...chosen.entries()].map(([path, item]) => toRow(path, item));
  const rest = docs.filter((doc) => !chosen.has(doc.path)).map((doc) => toRow(doc.path, null));
  return [...attached, ...rest];
}

/** Case-insensitive path match; an empty query keeps every row. */
export function filterRows(rows: readonly ContextRow[], query: string): ContextRow[] {
  const q = query.trim().toLowerCase();
  return q === "" ? [...rows] : rows.filter((row) => row.path.toLowerCase().includes(q));
}

export function togglePath(paths: readonly string[], path: string): string[] {
  return paths.includes(path) ? paths.filter((p) => p !== path) : [...paths, path];
}

/** Move `path` to index `to` (clamped no-op when out of range or unknown). */
export function movePath(paths: readonly string[], path: string, to: number): string[] {
  const from = paths.indexOf(path);
  if (from < 0 || to < 0 || to >= paths.length || from === to) return [...paths];
  const next = [...paths];
  next.splice(from, 1);
  next.splice(to, 0, path);
  return next;
}

/** Distinct effective paths. */
export function countAttached(items: readonly ContextAttachment[]): number {
  return new Set(items.map((item) => item.path)).size;
}
