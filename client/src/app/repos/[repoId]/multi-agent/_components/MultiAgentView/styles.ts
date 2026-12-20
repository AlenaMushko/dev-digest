import type { CSSProperties } from "react";

export const s = {
  root: { padding: "24px 32px 44px", maxWidth: 1280, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 } satisfies CSSProperties,
  header: { display: "flex", flexDirection: "column", gap: 10 } satisfies CSSProperties,
  titleRow: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" } satisfies CSSProperties,
  h1: { fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0 } satisfies CSSProperties,
  prNumber: { fontSize: 18, color: "var(--text-muted)" } satisfies CSSProperties,
  meta: { display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", fontSize: 13, color: "var(--text-secondary)" } satisfies CSSProperties,
  controls: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" } satisfies CSSProperties,
  select: {
    padding: "6px 10px",
    borderRadius: 7,
    border: "1px solid var(--border-strong)",
    background: "var(--bg-elevated)",
    color: "var(--text-primary)",
    fontSize: 13,
  } satisfies CSSProperties,
  toggle: { display: "inline-flex", gap: 4 } satisfies CSSProperties,
  alert: { display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: "var(--crit)" } satisfies CSSProperties,
  state: { padding: "60px 28px", textAlign: "center", color: "var(--text-muted)", fontSize: 14 } satisfies CSSProperties,
} as const;
