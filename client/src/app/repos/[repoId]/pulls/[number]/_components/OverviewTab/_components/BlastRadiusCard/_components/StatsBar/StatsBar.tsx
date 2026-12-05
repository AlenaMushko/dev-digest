import React from "react";
import { useTranslations } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import { Icon } from "@devdigest/ui";
import { s } from "../../styles";

/** Prints the SERVER's numbers (`stats`); never recounts from `downstream`. */
export function StatsBar({ stats }: { stats: BlastRadius["stats"] }) {
  const t = useTranslations("blast");
  const items = [
    { key: "symbols", n: stats.symbols, icon: Icon.Code },
    { key: "callers", n: stats.callers, icon: Icon.CornerDownRight },
    { key: "endpoints", n: stats.endpoints, icon: Icon.Globe },
    { key: "crons", n: stats.crons, icon: Icon.Clock },
  ] as const;
  return (
    <div style={s.stats} data-testid="blast-stats">
      {items.map(({ key, n, icon: I }) => (
        <span key={key} data-testid={`blast-stat-${key}`}>
          <I size={13} style={{ verticalAlign: "-2px", marginRight: 5, color: "var(--text-muted)" }} />
          <span style={s.statNum}>{n}</span>
          {t(`stat.${key}`)}
        </span>
      ))}
    </div>
  );
}
