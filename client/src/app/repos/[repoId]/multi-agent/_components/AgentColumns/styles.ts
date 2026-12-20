import type { CSSProperties } from "react";

export const COLUMN_MIN_WIDTH = 300;

export const s = {
  scroller: { display: "flex", gap: 14, overflowX: "auto", paddingBottom: 6, alignItems: "stretch" } satisfies CSSProperties,
  column: {
    flex: `1 0 ${COLUMN_MIN_WIDTH}px`,
    minWidth: COLUMN_MIN_WIDTH,
    display: "flex",
    flexDirection: "column",
    border: "1px solid var(--border)",
    borderRadius: 10,
    background: "var(--bg-elevated)",
  } satisfies CSSProperties,
  header: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "12px 14px",
    borderBottom: "1px solid var(--border)",
  } satisfies CSSProperties,
  headerText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 } satisfies CSSProperties,
  name: { fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } satisfies CSSProperties,
  meta: { display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  body: { flex: 1, padding: 12, display: "flex", flexDirection: "column", gap: 10 } satisfies CSSProperties,
  finding: { display: "flex", flexDirection: "column", gap: 4, padding: "8px 10px", borderRadius: 7, border: "1px solid var(--border)" } satisfies CSSProperties,
  findingTitle: { fontSize: 13, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } satisfies CSSProperties,
  location: { fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  error: { fontSize: 13, color: "var(--crit)", wordBreak: "break-word" } satisfies CSSProperties,
  live: { fontSize: 13, color: "var(--text-secondary)" } satisfies CSSProperties,
  muted: { fontSize: 13, color: "var(--text-muted)" } satisfies CSSProperties,
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "10px 14px",
    borderTop: "1px solid var(--border)",
    fontSize: 12,
    color: "var(--text-muted)",
  } satisfies CSSProperties,
} as const;
