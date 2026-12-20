/** Runner constants shared by the runner, the workflow generator and the artifact reader. */

export const RUNNER_VERSION = '1';

/** Exit codes of `agent-runner.mjs` (spec R8). */
export const EXIT_PASS = 0;
export const EXIT_FAIL = 1;
export const EXIT_ERROR = 2;
export const EXIT_FORK = 3;

export const RESULT_FILE = 'devdigest-result.json';
export const ARTIFACT_NAME_PREFIX = 'devdigest-result-';

/**
 * Exact GitHub 422 messages that mean "native review event unavailable" (R7). EMPTY
 * (PV-1): the docs list no message string, so every 422 is a publishing failure and no
 * COMMENT fallback happens. Tests inject their own list.
 */
export const NATIVE_EVENT_UNAVAILABLE: readonly string[] = [];

/** Untrusted-artifact bounds (AC-77, AC-103). */
export const MAX_ARTIFACT_ZIP_BYTES = 1024 * 1024;
export const MAX_ARTIFACT_JSON_BYTES = 64 * 1024;
/**
 * Compressed bytes fed to the inflater per push. fflate emits output only after a whole
 * push is inflated, so a large push would allocate the full expansion before the byte cap
 * runs; at most 256 bytes (≈ 264 KiB worst-case output) keeps memory bounded (PV-7).
 */
export const ARTIFACT_PUSH_CHUNK_BYTES = 256;

/** Diff bounds (AC-97, AC-98). */
export const MAX_REVIEW_FILES = 100;
export const MAX_PATCH_BYTES = 256 * 1024;
