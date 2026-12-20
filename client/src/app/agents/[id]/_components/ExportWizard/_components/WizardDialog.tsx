"use client";

import React from "react";
import { IconBtn } from "@devdigest/ui";
import { s } from "../styles";

const FOCUSABLE = "button:not([disabled]),[href],input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])";

/**
 * Focus-trapped modal dialog (NFR-8): focus moves in on open and returns to the opener on close,
 * Tab / Shift+Tab wrap inside, Escape closes. Named by its title via aria-labelledby.
 */
export function WizardDialog({
  title,
  subtitle,
  closeLabel,
  onClose,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  closeLabel: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();

  React.useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div style={s.overlay}>
      <div style={s.scrim} onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown} style={s.dialog}>
        <div style={s.head}>
          <div style={{ flex: 1 }}>
            <h2 id={titleId} style={s.title}>
              {title}
            </h2>
            {subtitle && <p style={s.subtitle}>{subtitle}</p>}
          </div>
          <IconBtn icon="X" label={closeLabel} onClick={onClose} />
        </div>
        {children}
        {footer}
      </div>
    </div>
  );
}
