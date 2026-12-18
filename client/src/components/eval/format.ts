/** Display helpers shared by the eval components (pure). */

/** 0.82 → "82"; null → null (callers render the "—" placeholder). */
export function pct(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : String(Math.round(v * 100));
}

/** Signed difference in whole percentage points, or null when undefined / zero-rounded. */
export function points(delta: number | null | undefined): number | null {
  return delta === null || delta === undefined ? null : Math.round(delta * 100);
}

export function usd(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : `$${v.toFixed(2)}`;
}

/** ISO timestamp → "2026-12-01 09:14" (UTC, deterministic). */
export function ranAt(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export const isActiveStatus = (s: string | undefined): boolean => s === "queued" || s === "running";
