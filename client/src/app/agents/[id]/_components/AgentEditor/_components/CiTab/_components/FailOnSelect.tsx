"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CiFailOn } from "@devdigest/shared";
import { useUpdateAgent } from "@/lib/hooks/agents";
import { useToast } from "@/lib/toast";
import { FAIL_ON_VALUES } from "../constants";
import { s } from "../styles";

/** "Fail CI on" (AC-54): bound to `agents.ci_fail_on` through the existing agent update. */
export function FailOnSelect({ agentId, value }: { agentId: string; value: CiFailOn }) {
  const t = useTranslations("ci");
  const toast = useToast();
  const update = useUpdateAgent();
  return (
    <div>
      <label style={s.failOn}>
        <span>{t("failOn.label")}</span>
        <select
          aria-label={t("failOn.label")}
          style={s.select}
          value={value}
          disabled={update.isPending}
          onChange={(e) =>
            update.mutate(
              { id: agentId, patch: { ci_fail_on: e.target.value as CiFailOn } },
              { onSuccess: () => toast.success(t("failOn.saved")) },
            )
          }
        >
          {FAIL_ON_VALUES.map((v) => (
            <option key={v} value={v}>
              {t(`failOn.options.${v}`)}
            </option>
          ))}
        </select>
      </label>
      <p style={s.help}>{t("failOn.verdictHelp")}</p>
    </div>
  );
}
