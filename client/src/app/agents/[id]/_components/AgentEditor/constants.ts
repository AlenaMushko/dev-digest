import type { IconName } from "@devdigest/ui";

/** Editor tab descriptor. `labelKey` resolves under the `agents` namespace. */
export interface EditorTab {
  key: string;
  labelKey: string;
  icon: IconName;
}

/** Editor tabs: Config, Skills, Context and CI (Export to CI, spec export-to-ci AC-86). */
export const TABS: readonly EditorTab[] = [
  { key: "config", labelKey: "editor.tabs.config", icon: "Settings" },
  { key: "skills", labelKey: "editor.tabs.skills", icon: "Sparkles" },
  { key: "context", labelKey: "editor.tabs.context", icon: "FileText" },
  { key: "ci", labelKey: "editor.tabs.ci", icon: "Workflow" },
];

/** `?tab=` values the editor accepts; anything else falls back to `DEFAULT_TAB`. */
export const VALID_TABS: readonly string[] = TABS.map((tab) => tab.key);

export const DEFAULT_TAB = "config";

/** Add-repository screen (Context tab link when the workspace has no repos). */
export const ADD_REPO_ROUTE = "/onboarding";
