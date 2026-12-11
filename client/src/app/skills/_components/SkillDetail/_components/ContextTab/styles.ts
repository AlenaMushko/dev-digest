import type { CSSProperties } from "react";

/** Co-located styles for the skill ContextTab. */
export const s = {
  wrap: { maxWidth: 760, display: "flex", flexDirection: "column", gap: 12 } satisfies CSSProperties,
  header: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" } satisfies CSSProperties,
  h2: { fontSize: 18, fontWeight: 700 } satisfies CSSProperties,
  hint: { fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 } satisfies CSSProperties,
  link: { color: "var(--accent)" } satisfies CSSProperties,
  serializesLabel: { fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" } satisfies CSSProperties,
  pre: {
    margin: 0,
    padding: 10,
    fontSize: 12,
    fontFamily: "var(--font-mono, monospace)",
    background: "var(--bg-subtle, var(--surface))",
    border: "1px solid var(--border)",
    borderRadius: 6,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  } satisfies CSSProperties,
} as const;
