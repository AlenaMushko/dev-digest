/** Limits and fixed parameters of the eval module (spec AC-6, AC-18, AC-31). */
export const MAX_INPUT_DIFF_BYTES = 200 * 1024;
export const MAX_INPUT_FILES_BYTES = 400 * 1024;
export const MAX_EXPECTATIONS = 100;
export const MAX_NAME_CHARS = 120;
export const MAX_CASES_PER_AGENT = 100;
export const RUN_CONCURRENCY = 3;
export const RUN_HISTORY_MAX_LIMIT = 50;
export const RUN_HISTORY_DEFAULT_LIMIT = 20;
/** A drop of at least this much in a metric raises the regression alert (AC-32). */
export const ALERT_DROP_THRESHOLD = 0.02;
