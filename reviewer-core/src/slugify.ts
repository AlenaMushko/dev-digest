/**
 * Convert free text into a lowercase dash-separated slug.
 *
 * Rules: trim; lowercase (locale-independent `toLowerCase`); every run of
 * whitespace, `_` or `-` becomes a single `-`; one leading and one trailing
 * `-` are dropped. Other characters are kept as-is.
 *
 * The output is NOT HTML-escaped: escape it before rendering into markup.
 */
export function slugify(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-|-$/g, '');
}
