import { ApiError } from "@/lib/api";
import { BYTES_PER_KIB, SAVE_ERROR_CODES } from "./constants";

export interface TreeGroup<T extends { path: string }> {
  /** Directory of the files ("" for the repo root). */
  dir: string;
  files: Array<{ name: string; item: T }>;
}

/** Last path segment. */
export function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}

/** Group items by their directory; groups and files are sorted alphabetically. */
export function buildTree<T extends { path: string }>(items: T[]): TreeGroup<T>[] {
  const byDir = new Map<string, TreeGroup<T>>();
  for (const item of items) {
    const i = item.path.lastIndexOf("/");
    const dir = i === -1 ? "" : item.path.slice(0, i);
    const group = byDir.get(dir) ?? { dir, files: [] };
    group.files.push({ name: baseName(item.path), item });
    byDir.set(dir, group);
  }
  const groups = [...byDir.values()];
  for (const g of groups) g.files.sort((a, b) => a.name.localeCompare(b.name));
  return groups.sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Normalize CRLF / CR line endings to LF. */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Size of `text` in UTF-8 bytes. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Bytes → KiB with one decimal. */
export function toKiB(bytes: number): number {
  return Math.round((bytes / BYTES_PER_KIB) * 10) / 10;
}

/** i18n key (inside the `context` namespace) for a failed save. */
export function saveErrorKey(err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  const known = SAVE_ERROR_CODES.find((c) => c === code);
  return `editor.saveError.${known ?? "generic"}`;
}

/** Ctrl/Cmd+S (without Alt). */
export function isSaveShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s";
}
