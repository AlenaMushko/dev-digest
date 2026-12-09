/* Overview helpers. GitHub PR bodies (dependabot, templates) mix markdown with
   raw HTML (<details>, <h2>, <li>, <code>…). The shared <Markdown> renderer shows
   raw HTML as literal text, so the HTML is converted to plain markdown first.
   Every pattern below is linear (no nested quantifiers) so a hostile body can't
   trigger catastrophic backtracking. */

import type { BriefFileRef } from "@devdigest/shared";

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

const MAX_BODY_CHARS = 20_000;

export function descriptionToMarkdown(body: string): string {
  let t = body.slice(0, MAX_BODY_CHARS);
  t = t.replace(/<!--[\s\S]*?-->/g, "");
  t = t.replace(/<summary[^<>]*>([\s\S]*?)<\/summary>/gi, "\n**$1**\n");
  t = t.replace(/<h([1-6])[^<>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, text: string) => `\n${"#".repeat(Number(n))} ${text.trim()}\n`);
  t = t.replace(/<a\s[^<>]*?href="([^"<>]*)"[^<>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
  t = t.replace(/<code[^<>]*>([\s\S]*?)<\/code>/gi, "`$1`");
  t = t.replace(/<li[^<>]*>/gi, "\n- ");
  t = t.replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<\/(p|div|ul|ol|li|blockquote|details|summary|h[1-6])>/gi, "\n");
  t = t.replace(/<\/?[a-zA-Z][^<>]*>/g, "");
  t = t.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e] ?? e);
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/** Query-only deep link into Files changed (the parent pushes it on the current PR route).
    `line` and `sha` are omitted when the ref has no start line. */
export function briefDiffHref(ref: BriefFileRef): string {
  let href = `?tab=diff&file=${encodeURIComponent(ref.path)}`;
  if (ref.start_line != null) {
    href += `&line=${ref.start_line}`;
    if (ref.sha) href += `&sha=${encodeURIComponent(ref.sha)}`;
  }
  return href;
}

/** `path:start-end` / `path:line` / `path`. */
export function formatRef(ref: BriefFileRef): string {
  if (ref.start_line == null) return ref.path;
  if (ref.end_line != null && ref.end_line !== ref.start_line) return `${ref.path}:${ref.start_line}-${ref.end_line}`;
  return `${ref.path}:${ref.start_line}`;
}
