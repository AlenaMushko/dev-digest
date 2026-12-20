import type { CSSProperties } from "react";

/** Co-located styles for CiRunsView. */
export const s = {
  page: { padding: "24px 32px 44px", maxWidth: 1280, margin: "0 auto" } satisfies CSSProperties,
  header: { display: "flex", alignItems: "center", gap: 14, marginBottom: 20 } satisfies CSSProperties,
  headerText: { flex: 1 } satisfies CSSProperties,
  h1: { fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" } satisfies CSSProperties,
  subtitle: { fontSize: 14, color: "var(--text-secondary)", marginTop: 4 } satisfies CSSProperties,
  auto: { fontSize: 12, color: "var(--text-muted)" } satisfies CSSProperties,
  skeletons: { display: "grid", gap: 8 } satisfies CSSProperties,
  more: { display: "flex", justifyContent: "center", marginTop: 14 } satisfies CSSProperties,
} as const;
