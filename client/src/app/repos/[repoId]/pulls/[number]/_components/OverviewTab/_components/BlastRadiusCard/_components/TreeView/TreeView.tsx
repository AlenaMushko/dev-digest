import React, { useState } from "react";
import { useTranslations } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import { Icon } from "@devdigest/ui";
import { callerHref, isCapped } from "../../helpers";
import { s } from "../../styles";

/** Collapsible tree: changed symbol → callers (GitHub links at the index sha) → endpoint/cron chips. */
export function TreeView({ blast, repoFullName }: { blast: BlastRadius; repoFullName: string | null }) {
  const t = useTranslations("blast");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (symbol: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(symbol)) next.add(symbol);
      return next;
    });

  return (
    <ul style={s.tree} data-testid="blast-tree">
      {blast.downstream.map((d) => {
        const open = !collapsed.has(d.symbol);
        const Chevron = open ? Icon.ChevronDown : Icon.ChevronRight;
        return (
          <li key={d.symbol}>
            <button type="button" style={s.symbolHead} aria-expanded={open} onClick={() => toggle(d.symbol)}>
              <span style={s.symbolName}>
                <Chevron size={14} />
                <Icon.Code size={14} />
                {d.symbol}()
              </span>
              <span style={s.count}>{t("callerCount", { count: d.callers_total })}</span>
            </button>
            {open && (
              <>
                <ul style={s.callers}>
                  {d.callers.map((c) => {
                    const href = callerHref(repoFullName, blast.index_sha, c.file, c.line);
                    const label = `${c.file}:${c.line}`;
                    return (
                      <li key={`${c.file}:${c.line}:${c.name}`} style={s.caller}>
                        <Icon.CornerDownRight size={12} style={{ color: "var(--text-muted)" }} />
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={s.callerLink}
                            aria-label={t("openOnGitHub", { file: c.file, line: c.line })}
                          >
                            {label}
                          </a>
                        ) : (
                          <span style={s.callerText}>{label}</span>
                        )}
                        <span style={s.callerName}>{c.name}</span>
                      </li>
                    );
                  })}
                  {isCapped(d) && (
                    <li style={s.hint}>{t("truncatedHint", { shown: d.callers.length, total: d.callers_total })}</li>
                  )}
                </ul>
                {(d.endpoints_affected.length > 0 || d.crons_affected.length > 0) && (
                  <div style={s.chips}>
                    {d.endpoints_affected.map((e) => (
                      <span key={e} style={{ ...s.chip, ...s.endpointChip }}>
                        <Icon.Globe size={12} />
                        {e}
                      </span>
                    ))}
                    {d.crons_affected.map((c) => (
                      <span key={c} style={{ ...s.chip, ...s.cronChip }}>
                        <Icon.Clock size={12} />
                        {c}
                      </span>
                    ))}
                  </div>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
