/** Max agents in one multi-agent run. */
export const MAX_AGENTS_PER_RUN = 8;
/** Number of recent comparable runs used for estimates. */
export const ESTIMATE_WINDOW = 20;
/** Inclusive Jaccard threshold for two finding titles to match (grouping item 8). */
export const JACCARD_THRESHOLD = 0.5;
/** Title tokens shorter than this are dropped (grouping item 6). */
export const MIN_TITLE_TOKEN_LENGTH = 3;
/** Fixed stop-word list dropped from title tokens (grouping item 6). */
export const TITLE_STOP_WORDS: ReadonlySet<string> = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'are', 'was', 'has', 'have', 'not',
]);
