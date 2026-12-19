"use client";

import React from "react";
import { s } from "../styles";
import { STEPS } from "../constants";

/** The four steps; the current one carries aria-current="step" and is also bold (text, not colour only). */
export function Stepper({ step, label, names }: { step: number; label: string; names: Record<string, string> }) {
  return (
    <ol aria-label={label} style={s.steps}>
      {STEPS.map((key, i) => (
        <li
          key={key}
          aria-current={i === step ? "step" : undefined}
          style={{ fontWeight: i === step ? 700 : 500, color: i <= step ? "var(--text-primary)" : "var(--text-muted)" }}
        >
          <span>{names[key]}</span>
          {i < STEPS.length - 1 && <span aria-hidden="true"> ›</span>}
        </li>
      ))}
    </ol>
  );
}
