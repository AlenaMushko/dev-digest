"use client";

import React from "react";
import { s } from "../styles";
import { STEPS } from "../constants";

/**
 * The four steps as numbered badges joined by lines: done = green check, current = blue number
 * (aria-current="step" and bold text, so it is not conveyed by colour only), upcoming = muted number.
 */
export function Stepper({ step, label, names }: { step: number; label: string; names: Record<string, string> }) {
  return (
    <ol aria-label={label} style={s.steps}>
      {STEPS.map((key, i) => {
        const done = i < step;
        const last = i === STEPS.length - 1;
        return (
          <li
            key={key}
            aria-current={i === step ? "step" : undefined}
            style={{ ...s.step, ...(last ? null : s.stepGrow), fontWeight: i === step ? 700 : 500, color: i <= step ? "var(--text-primary)" : "var(--text-muted)" }}
          >
            <span aria-hidden="true" style={{ ...s.stepBadge, ...(done ? s.stepBadgeDone : null), ...(i === step ? s.stepBadgeNow : null) }}>
              {done ? "\u2713" : i + 1}
            </span>
            <span>{names[key]}</span>
            {!last && <span aria-hidden="true" style={{ ...s.stepLine, ...(done ? s.stepLineDone : null) }} />}
          </li>
        );
      })}
    </ol>
  );
}
