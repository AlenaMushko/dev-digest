/** One colour per eval metric, shared by cards, trend chart and table bars (design tokens only). */
export const METRIC_COLOR = {
  recall: "var(--accent)",
  precision: "var(--ok)",
  grounding_pass_rate: "var(--warn)",
} as const;

export type EvalMetricKey = keyof typeof METRIC_COLOR;
