"use client";

import React from "react";
import { s } from "../styles";

/**
 * A radio card (role="radio", roving via the surrounding radiogroup): reachable with Tab, operable
 * with Enter / Space, `aria-disabled` + a visible reason when it cannot be chosen (NFR-8).
 */
export function ChoiceCard({
  checked,
  disabled = false,
  title,
  badge,
  description,
  reason,
  onSelect,
}: {
  checked: boolean;
  disabled?: boolean;
  title: React.ReactNode;
  badge?: React.ReactNode;
  description?: React.ReactNode;
  reason?: React.ReactNode;
  onSelect: () => void;
}) {
  const id = React.useId();
  const pick = () => {
    if (!disabled) onSelect();
  };
  return (
    <div
      role="radio"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      aria-labelledby={`${id}-title`}
      aria-describedby={description || reason ? `${id}-desc` : undefined}
      tabIndex={0}
      onClick={pick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        }
      }}
      style={{ ...s.card, ...(checked ? s.cardOn : null), ...(disabled ? s.cardOff : null) }}
    >
      <span style={s.cardTitle}>
        <span aria-hidden="true" style={{ ...s.dot, ...(checked ? s.dotOn : null) }} />
        <span id={`${id}-title`}>{title}</span>
        {badge}
      </span>
      {(description || reason) && (
        <span id={`${id}-desc`} style={{ display: "grid", gap: 2 }}>
          {description && <span style={s.cardBody}>{description}</span>}
          {reason && <span style={s.reason}>{reason}</span>}
        </span>
      )}
    </div>
  );
}
