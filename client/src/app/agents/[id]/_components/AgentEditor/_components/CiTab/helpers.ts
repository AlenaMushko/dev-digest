import type { CiInstallation } from "@devdigest/shared";

/** Replaced installations are history, never listed (AC-87). */
export const liveInstallations = (all: CiInstallation[]): CiInstallation[] => all.filter((i) => i.status !== "replaced");

/** "Active in N repos" counts only `active` installations (AC-88). */
export const activeCount = (all: CiInstallation[]): number => all.filter((i) => i.status === "active").length;

export const hasOutdated = (all: CiInstallation[]): boolean => all.some((i) => i.status === "outdated");

/** Status key used for i18n; legacy rows without a status read as `unknown`. */
export const statusKey = (i: Pick<CiInstallation, "status">): string => i.status ?? "unknown";
