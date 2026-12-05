import type { BlastRadius } from "@devdigest/shared";

export const SHORT_SHA_LENGTH = 7;

/** Every `reason` the server can send; each has a `degraded.<reason>` message. */
export const DEGRADED_REASONS = ["flag_off", "index_failed", "index_partial", "repo_too_large", "no_data"] as const;
export type DegradedReason = NonNullable<BlastRadius["reason"]>;
