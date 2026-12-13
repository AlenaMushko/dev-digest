"use client";

import { Sparkline as UiSparkline } from "@devdigest/ui";

export interface SparklineProps {
  values: (number | null)[];
  label?: string;
  color?: string;
}

/** Trend line over the non-null points; nothing below two points (reuses the kit's inline-SVG sparkline). */
export function Sparkline({ values, label, color }: SparklineProps): React.ReactElement | null {
  const data = values.filter((v): v is number => v !== null);
  if (data.length < 2) return null;
  return (
    <span role="img" aria-label={label} style={{ display: "inline-block" }}>
      <UiSparkline data={data} color={color} />
    </span>
  );
}
