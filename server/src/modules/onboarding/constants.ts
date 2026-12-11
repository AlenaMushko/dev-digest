/** Onboarding generator constants (spec AC-1, AC-3, AC-12, AC-13, AC-27, AC-59, AC-61, NFR-3). */

export const ONBOARDING_JOB_KIND = 'onboarding-generate';

/** AC-1: the only paths ever read, relative to the clone root (`<dir>/package.json` comes from AC-5). */
export const MANIFEST_ALLOWLIST = [
  'package.json',
  'pnpm-workspace.yaml',
  'lerna.json',
  'turbo.json',
  'nx.json',
  'tsconfig.json',
  'Makefile',
  'justfile',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  '.env.example',
  '.nvmrc',
  '.node-version',
  '.tool-versions',
  'README.md',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
] as const;

export const COMPOSE_FILES = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
] as const;

// ---- Limits (NFR-3, AC-12, AC-13) ----
export const MAX_FILE_BYTES = 32768;
export const MAX_FILES_READ = 40;
export const MAX_WORKSPACE_PACKAGES = 20;
export const MAX_CRITICAL_PATHS = 8;
export const MAX_READING_PATH = 10;
export const MAX_RUN_STEPS = 10;
export const MAX_TASKS = 5;
export const MAX_DIAGRAM_NODES = 12;
export const MAX_DEPENDENCIES = 50;
export const MAX_EVIDENCE = 5;
export const MAX_STATEMENTS = 12;
export const MAX_LABEL_CHARS = 60;

export const INPUT_TOKEN_BUDGET = 24000;
export const TOKEN_SAFETY_MARGIN = 1.15;
export const EXCERPT_MAX_BYTES = 3 * 1024;
export const SHED_DEPENDENCY_KEEP = 20;
export const SHED_ENDPOINT_KEEP = 40;
export const SHED_PACKAGE_KEEP = 10;

export const LLM_MAX_TOKENS = 6000;
export const LLM_TIMEOUT_MS = 90000;
/** Handler guard (D7): the LLM deadline is `min(LLM_TIMEOUT_MS, HANDLER_GUARD_MS - elapsed)`. */
export const HANDLER_GUARD_MS = 115000;
/** Below this many remaining ms no request is made (`llm_timeout`, skeleton). */
export const MIN_LLM_WINDOW_MS = 10000;

export const COOLDOWN_SECONDS = 60;
export const QUEUED_LEASE_SECONDS = 300;
export const RUNNING_LEASE_SECONDS = 150;

// ---- Name validation (AC-3, AC-61) ----
export const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const SCRIPT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,63}$/;
export const TARGET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** AC-6 priority list for root scripts and Makefile targets. */
export const SCRIPT_PRIORITY = ['dev', 'start', 'serve', 'build', 'test', 'lint', 'typecheck'] as const;

// ---- Redaction (AC-59) ----
export const REDACTED = '[REDACTED]';
/** AC-59 entropy class: tokens of 32+ chars at >= 4.0 bits per character. */
export const ENTROPY_MIN_LENGTH = 32;
export const ENTROPY_MIN_BITS = 4.0;

export interface RedactionPattern {
  /** Stable class name; the key in `coverage.redactions.*`. */
  cls: string;
  /** Global, linear-time regex. Use with `String.replace` (it resets `lastIndex`). */
  pattern: RegExp;
  /** Capture group whose text is replaced (the rest of the match is kept). Whole match when absent. */
  valueGroup?: number;
}

/**
 * Applied in this fixed order (deterministic counts, AC-7). The entropy class
 * is `ENTROPY_TOKEN_RE` + the thresholds above and runs last, outside this table.
 */
export const REDACTION_PATTERNS: readonly RedactionPattern[] = [
  { cls: 'pem', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { cls: 'sk', pattern: /\bsk[-_](?:live_)?[A-Za-z0-9_-]{20,}/g },
  { cls: 'aws', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { cls: 'github', pattern: /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g },
  { cls: 'slack', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { cls: 'google', pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { cls: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g },
  { cls: 'url_userinfo', pattern: /(:\/\/)([^\s/:@]+:[^\s/@]+)(@)/g, valueGroup: 2 },
  {
    cls: 'assignment',
    pattern: /\b(?:password|secret|token|api[_-]?key)\s*[:=]\s*(\S{8,})/gi,
    valueGroup: 1,
  },
];

export const ENTROPY_CLASS = 'entropy';
export const ENTROPY_TOKEN_RE = /[A-Za-z0-9+/=_-]{32,}/g;
