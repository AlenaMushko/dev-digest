import type { CiFailOn } from "@devdigest/shared";

/** "Fail CI on" choices, in the order the agent config shows them (AC-54). */
export const FAIL_ON_VALUES: readonly CiFailOn[] = ["never", "critical", "warning", "any"];
