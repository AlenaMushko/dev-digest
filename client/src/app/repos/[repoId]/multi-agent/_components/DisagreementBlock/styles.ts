import type { CSSProperties } from "react";

export const s = {
  root: { display: "flex", flexDirection: "column", gap: 12 } satisfies CSSProperties,
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 } satisfies CSSProperties,
  title: { fontSize: 16, fontWeight: 600, color: "var(--text-primary)" } satisfies CSSProperties,
  toggle: { display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-secondary)" } satisfies CSSProperties,
  group: {
    border: "1px solid var(--border)",
    borderRadius: 10,
    background: "var(--bg-elevated)",
    padding: "12px 14px",
    display: "flex",
    flexDirection: "column",
    gap: 8,
  } satisfies CSSProperties,
  groupHead: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" } satisfies CSSProperties,
  groupTitle: { fontWeight: 600, color: "var(--text-primary)", minWidth: 0, wordBreak: "break-word" } satisfies CSSProperties,
  location: { fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  reasons: { display: "flex", gap: 6, flexWrap: "wrap" } satisfies CSSProperties,
  takes: { display: "flex", flexDirection: "column", gap: 6 } satisfies CSSProperties,
  take: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 13 } satisfies CSSProperties,
  agent: { color: "var(--text-primary)", fontWeight: 500 } satisfies CSSProperties,
  state: { color: "var(--text-secondary)" } satisfies CSSProperties,
  expanded: { display: "flex", flexDirection: "column", gap: 4, paddingLeft: 12, marginTop: 4 } satisfies CSSProperties,
  expandedItem: { display: "flex", alignItems: "center", gap: 8, fontSize: 12 } satisfies CSSProperties,
  muted: { fontSize: 13, color: "var(--text-muted)" } satisfies CSSProperties,
} as const;
