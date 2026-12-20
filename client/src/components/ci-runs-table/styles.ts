import type { CSSProperties } from "react";

export const s = {
  wrap: { overflowX: "auto", border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-surface)" } satisfies CSSProperties,
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13 } satisfies CSSProperties,
  th: { textAlign: "left", padding: "10px 12px", fontSize: 12, fontWeight: 600, color: "var(--text-muted)", borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" } satisfies CSSProperties,
  td: { padding: "10px 12px", borderBottom: "1px solid var(--border)", verticalAlign: "top", color: "var(--text-primary)" } satisfies CSSProperties,
  muted: { color: "var(--text-muted)" } satisfies CSSProperties,
  reason: { display: "block", fontSize: 12, color: "var(--text-secondary)", marginTop: 2 } satisfies CSSProperties,
  error: { display: "block", fontSize: 12, color: "var(--crit)", marginTop: 2, wordBreak: "break-word" } satisfies CSSProperties,
  help: { fontSize: 12, color: "var(--text-muted)", margin: "0 0 10px", lineHeight: 1.45 } satisfies CSSProperties,
  link: { color: "var(--accent)" } satisfies CSSProperties,
} as const;
