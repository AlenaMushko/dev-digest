import type { CSSProperties } from "react";

export const s = {
  root: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" } satisfies CSSProperties,
  input: {
    width: 220,
    padding: "6px 10px",
    borderRadius: 7,
    border: "1px solid var(--border-strong)",
    background: "var(--bg-elevated)",
    color: "var(--text-primary)",
    fontSize: 13,
  } satisfies CSSProperties,
  hint: { fontSize: 13, color: "var(--crit)" } satisfies CSSProperties,
} as const;
