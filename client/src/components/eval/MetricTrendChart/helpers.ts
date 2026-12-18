import type { EvalTrendPoint } from "@devdigest/shared";

export interface Pt {
  x: number;
  y: number;
  v: number;
}

/** Splits a series into runs of consecutive non-null points so a missing value breaks the line (no fake 0). */
export function segments(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push({ x: x(i), y: y(v), v });
  });
  if (cur.length) out.push(cur);
  return out;
}

export const toPath = (pts: Pt[]): string => pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

export const seriesOf = (points: EvalTrendPoint[], k: "recall" | "precision" | "grounding_pass_rate"): (number | null)[] =>
  points.map((p) => p[k]);
