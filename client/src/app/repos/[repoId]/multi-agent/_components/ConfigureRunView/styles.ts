import type { CSSProperties } from "react";
import type { AgentAccent } from "@/lib/agent-palette";

export const s = {
  root: { padding: "24px 32px 44px", maxWidth: 880, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 } satisfies CSSProperties,
  h1: { fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em" } satisfies CSSProperties,
  section: { display: "flex", flexDirection: "column", gap: 10 } satisfies CSSProperties,
  sectionHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } satisfies CSSProperties,
  sectionTitle: { fontSize: 13, fontWeight: 600, color: "var(--text-secondary)" } satisfies CSSProperties,
  cards: { display: "flex", flexDirection: "column", gap: 8 } satisfies CSSProperties,
  /* A selected card takes its agent's colour; `--accent` recolours the checkbox. */
  card: (accent: AgentAccent | null): CSSProperties => ({
    padding: "12px 14px",
    borderRadius: 9,
    border: "1px solid " + (accent ? accent.color : "var(--border)"),
    background: accent ? `rgba(${accent.rgb}, 0.08)` : "var(--bg-elevated)",
    ...(accent ? ({ "--accent": accent.color } as CSSProperties) : {}),
  }),
  iconTile: (accent: AgentAccent): CSSProperties => ({
    flexShrink: 0,
    width: 32,
    height: 32,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    color: accent.color,
    background: `rgba(${accent.rgb}, 0.14)`,
  }),
  cardRow: { display: "flex", alignItems: "flex-start", gap: 12, minWidth: 0 } satisfies CSSProperties,
  cardBody: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } satisfies CSSProperties,
  name: { color: "var(--text-primary)", fontWeight: 600 } satisfies CSSProperties,
  desc: { fontSize: 13, color: "var(--text-muted)" } satisfies CSSProperties,
  estimate: { fontSize: 12, color: "var(--text-secondary)" } satisfies CSSProperties,
  muted: { fontSize: 13, color: "var(--text-muted)" } satisfies CSSProperties,
  footer: {
    display: "flex",
    alignItems: "center",
    gap: 14,
    flexWrap: "wrap",
    paddingTop: 8,
    borderTop: "1px solid var(--border)",
  } satisfies CSSProperties,
  totals: { display: "flex", alignItems: "center", gap: 12, fontSize: 13, color: "var(--text-secondary)" } satisfies CSSProperties,
  alert: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontSize: 13,
    color: "var(--crit)",
  } satisfies CSSProperties,
} as const;
