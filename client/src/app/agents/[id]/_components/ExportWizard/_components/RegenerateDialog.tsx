"use client";

import React from "react";
import { Button } from "@devdigest/ui";
import { s } from "../styles";

/** AC-25: shown when triggers / post-as change while the workflow is hand-edited. Escape keeps the edits. */
export function RegenerateDialog({
  title,
  body,
  regenerateLabel,
  keepLabel,
  onRegenerate,
  onKeep,
}: {
  title: string;
  body: string;
  regenerateLabel: string;
  keepLabel: string;
  onRegenerate: () => void;
  onKeep: () => void;
}) {
  const id = React.useId();
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => ref.current?.focus(), []);
  return (
    <div style={s.alertBox}>
      <div
        ref={ref}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-b`}
        style={s.alert}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onKeep();
          }
        }}
      >
        <strong id={`${id}-t`}>{title}</strong>
        <p id={`${id}-b`} style={s.muted}>
          {body}
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <Button kind="secondary" onClick={onRegenerate}>
            {regenerateLabel}
          </Button>
          <Button kind="primary" onClick={onKeep}>
            {keepLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
