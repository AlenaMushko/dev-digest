"use client";

import React, { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import { GraphView } from "../GraphView";
import { s } from "../../styles";

/** Full-screen graph view: Esc or × closes it, focus moves in and returns to the opener. */
export function GraphOverlay({ downstream, onClose }: { downstream: BlastRadius["downstream"]; onClose: () => void }) {
  const t = useTranslations("blast");
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label={t("graph.ariaLabel")} style={s.overlay} data-testid="blast-graph-overlay">
      <button ref={closeRef} type="button" style={s.overlayClose} onClick={onClose} aria-label={t("graph.close")}>
        ×
      </button>
      <GraphView downstream={downstream} />
    </div>
  );
}
