import type { IconName } from "@devdigest/ui";
import type { SkillTab } from "../constants";

/** Tab bar entries (labels: `skills.detail.tabs.*`). No Evals tab in M2 (SPEC §3.5). */
/** Context tab: where "Add a repository" leads, and the first line of the serialized block. */
export const ADD_REPO_ROUTE = "/onboarding";
export const SERIALIZED_HEADING = "## Project context";

export const TAB_DEFS: readonly { key: SkillTab; icon: IconName }[] = [
  { key: "config", icon: "Settings" },
  { key: "preview", icon: "Eye" },
  { key: "stats", icon: "BarChart" },
  { key: "versions", icon: "History" },
  { key: "context", icon: "FileText" },
];
