/* AgentPicker — the PR-page run trigger. Pick 1-8 agents (enabled ones are
   preselected), see per-agent duration estimates, launch one multi-agent run. */
"use client";

import React from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, Checkbox, Icon } from "@devdigest/ui";
import { useAgents } from "@/lib/hooks/agents";
import { useMultiAgentLaunch, useRunEstimates } from "@/lib/hooks/multi-agent";
import { formatDurationMs } from "@/lib/format";
import { MAX_AGENTS } from "./constants";
import { s } from "./styles";

export type AgentPickerProps = {
  prId: string;
  /** PR is already merged/closed — dim the trigger and warn, but still allow. */
  warnMerged?: boolean;
  /** Fired the moment a launch starts. */
  onRunStart?: () => void;
  /** Fired once the run was created. */
  onRunsStarted?: () => void;
};

export function AgentPicker({ prId, warnMerged = false, onRunStart, onRunsStarted }: AgentPickerProps) {
  const t = useTranslations("runs");
  const tp = useTranslations("prReview");
  const router = useRouter();
  const { repoId } = useParams<{ repoId: string }>();
  const { data: agents } = useAgents();
  const { data: estimates } = useRunEstimates();
  const launcher = useMultiAgentLaunch(repoId, { navigate: false });

  const [open, setOpen] = React.useState(false);
  // null = "not touched since opening": the enabled agents are checked.
  const [picked, setPicked] = React.useState<Set<string> | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const list = agents ?? [];
  const estimateById = new Map((estimates?.agents ?? []).map((e) => [e.agent_id, e]));
  const checked = picked ?? new Set(list.filter((a) => a.enabled).map((a) => a.id));
  const ids = list.filter((a) => checked.has(a.id)).map((a) => a.id);
  const n = ids.length;

  const toggle = (id: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  const run = async () => {
    if (launcher.isPending || n === 0 || n > MAX_AGENTS) return;
    onRunStart?.();
    finish(await launcher.launch(prId, ids));
  };

  /** A created run closes the picker; a failed one keeps the selection. */
  const finish = (created: boolean) => {
    if (!created) return;
    setOpen(false);
    onRunsStarted?.();
  };

  return (
    <div ref={rootRef} style={s.root}>
      <span
        title={warnMerged ? tp("runReview.mergedTooltip") : undefined}
        style={warnMerged ? { opacity: 0.6 } : undefined}
      >
        <Button
          kind="primary"
          size="sm"
          icon="Sparkles"
          iconRight="ChevronDown"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setPicked(null);
            setOpen((o) => !o);
          }}
        >
          {tp("runReview.runReview")}
        </Button>
      </span>
      {open && (
        <div role="dialog" aria-label={tp("runReview.runReview")} style={s.panel}>
          {warnMerged && (
            <div style={s.warning}>
              <Icon.AlertTriangle size={13} />
              <span>{tp("runReview.mergedWarning")}</span>
            </div>
          )}
          <div style={s.list}>
            {list.map((a) => {
              const est = estimateById.get(a.id);
              return (
                <Checkbox
                  key={a.id}
                  checked={checked.has(a.id)}
                  onChange={(v) => toggle(a.id, v)}
                  label={
                    <span style={s.label}>
                      <span style={s.name}>{a.name}</span>
                      {!a.enabled && <span style={s.hint}>{t("picker.disabled")}</span>}
                      <span style={s.estimate} title={t("estimate.scope")}>
                        {est?.avg_duration_ms != null
                          ? t("estimate.approx", { value: formatDurationMs(est.avg_duration_ms) })
                          : t("estimate.noData")}
                      </span>
                    </span>
                  }
                />
              );
            })}
          </div>
          <div style={s.footer}>
            <Button kind="ghost" size="sm" onClick={() => router.push("/agents")}>
              {tp("runReview.configureAgents")}
            </Button>
            <div style={s.footerEnd}>
              <Button kind="ghost" size="sm" onClick={() => setPicked(new Set())}>
                {t("picker.clear")}
              </Button>
              {launcher.canRetry && (
                <Button kind="secondary" size="sm" onClick={() => void launcher.retry().then(finish)}>
                  {t("errors.retry")}
                </Button>
              )}
              <Button
                kind="primary"
                size="sm"
                loading={launcher.isPending}
                disabled={n === 0 || n > MAX_AGENTS || launcher.isPending}
                onClick={() => void run()}
              >
                {t("picker.run", { count: n })}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
