import type { CSSProperties } from "react";
import { PANEL_WIDTH } from "./constants";

export const s = {
  dimmed: { opacity: 0.6 } satisfies CSSProperties,
  root: { position: "relative", display: "inline-block" } satisfies CSSProperties,
  panel: {
    position: "absolute",
    top: "calc(100% + 6px)",
    right: 0,
    width: PANEL_WIDTH,
    background: "var(--bg-elevated)",
    border: "1px solid var(--border-strong)",
    borderRadius: 9,
    boxShadow: "var(--shadow-modal)",
    padding: 10,
    zIndex: 40,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  } satisfies CSSProperties,
  warning: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: 12,
    color: "var(--warn)",
  } satisfies CSSProperties,
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    maxHeight: 280,
    overflowY: "auto",
  } satisfies CSSProperties,
  label: {
    display: "inline-flex",
    flexDirection: "column",
    gap: 1,
    minWidth: 0,
  } satisfies CSSProperties,
  name: { color: "var(--text-primary)", fontWeight: 500 } satisfies CSSProperties,
  hint: { fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  estimate: { fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  } satisfies CSSProperties,
  footerEnd: { display: "flex", alignItems: "center", gap: 8 } satisfies CSSProperties,
} as const;
