import type { CSSProperties } from "react";

/** Co-located styles for CiTab. */
export const s = {
  wrap: { padding: "24px 28px 44px", maxWidth: 1100 } satisfies CSSProperties,
  header: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 6 } satisfies CSSProperties,
  h2: { fontSize: 18, fontWeight: 700, flex: 1 } satisfies CSSProperties,
  subtitle: { fontSize: 13, color: "var(--text-secondary)", marginBottom: 14 } satisfies CSSProperties,
  active: { fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" } satisfies CSSProperties,
  section: { marginTop: 22 } satisfies CSSProperties,
  h3: { fontSize: 14, fontWeight: 600, marginBottom: 10 } satisfies CSSProperties,
  hint: { fontSize: 13, color: "var(--text-primary)", background: "var(--warn-bg)", border: "1px solid var(--border-strong)", borderRadius: 8, padding: "9px 12px", margin: "12px 0" } satisfies CSSProperties,
  wrapTable: { overflowX: "auto", border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-surface)" } satisfies CSSProperties,
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13 } satisfies CSSProperties,
  th: { textAlign: "left", padding: "10px 12px", fontSize: 12, fontWeight: 600, color: "var(--text-muted)", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" } satisfies CSSProperties,
  td: { padding: "10px 12px", borderBottom: "1px solid var(--border)", verticalAlign: "top" } satisfies CSSProperties,
  muted: { color: "var(--text-muted)" } satisfies CSSProperties,
  link: { color: "var(--accent)" } satisfies CSSProperties,
  results: { margin: "12px 0", padding: 0, listStyle: "none", display: "grid", gap: 6, fontSize: 13 } satisfies CSSProperties,
  ok: { color: "var(--ok)" } satisfies CSSProperties,
  fail: { color: "var(--crit)" } satisfies CSSProperties,
  summary: { fontSize: 13, fontWeight: 600, margin: "10px 0 4px" } satisfies CSSProperties,
  failOn: { display: "flex", alignItems: "center", gap: 10, fontSize: 13, fontWeight: 600 } satisfies CSSProperties,
  select: { padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: 13 } satisfies CSSProperties,
  help: { fontSize: 12, color: "var(--text-muted)", marginTop: 6, lineHeight: 1.45 } satisfies CSSProperties,
} as const;
