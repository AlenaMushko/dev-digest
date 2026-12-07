/**
 * Runtime configuration, read once at startup from the environment.
 * Fails fast: a bad DEVDIGEST_API_URL is a startup error, never a warning —
 * the API has no auth and must only ever be reached over loopback.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface Config {
  /** Origin of the DevDigest API, no trailing slash, e.g. http://127.0.0.1:3001 */
  readonly apiUrl: string;
  /** Per-request timeout for API calls (ms). */
  readonly requestTimeoutMs: number;
  /** run_agent_on_pr wait bounds (seconds). */
  readonly wait: { readonly defaultSeconds: number; readonly minSeconds: number; readonly maxSeconds: number };
  /** Suggested delay before polling again, put in `still_running` results (seconds). */
  readonly pollAfterSeconds: number;
  /** Hard cap per tool response (chars of text + structuredContent). */
  readonly outputBudgetChars: { readonly concise: number; readonly full: number };
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const DEFAULT_API_URL = 'http://127.0.0.1:3001';

/** Validate DEVDIGEST_API_URL: http only, loopback host, numeric port, no credentials/path. */
export function parseApiUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConfigError(`DEVDIGEST_API_URL is not a valid URL: ${JSON.stringify(raw)}`);
  }
  if (u.protocol !== 'http:') {
    throw new ConfigError(`DEVDIGEST_API_URL must use http: (loopback only), got ${u.protocol}`);
  }
  if (!LOOPBACK_HOSTS.has(u.hostname)) {
    throw new ConfigError(
      `DEVDIGEST_API_URL host must be localhost, 127.0.0.1 or ::1 (the API has no auth), got ${u.hostname}`,
    );
  }
  if (u.username || u.password) {
    throw new ConfigError('DEVDIGEST_API_URL must not contain credentials');
  }
  if (u.port !== '' && !/^\d+$/.test(u.port)) {
    throw new ConfigError(`DEVDIGEST_API_URL port must be numeric, got ${u.port}`);
  }
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw new ConfigError('DEVDIGEST_API_URL must be an origin only (no path, query or fragment)');
  }
  return u.origin;
}

function intFromEnv(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be an integer in ${min}..${max}, got ${JSON.stringify(raw)}`);
  }
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    apiUrl: parseApiUrl(env.DEVDIGEST_API_URL?.trim() || DEFAULT_API_URL),
    requestTimeoutMs: 15_000,
    wait: {
      // Below the 60 s default request timeout of the MCP SDK client: a client-side timeout looks
      // like a user cancel and would cancel the run this call created. Longer: pass max_wait_seconds
      // (or DEVDIGEST_DEFAULT_WAIT_SECONDS) when the client's tool timeout allows it.
      defaultSeconds: intFromEnv(env, 'DEVDIGEST_DEFAULT_WAIT_SECONDS', 45, 10, 900),
      minSeconds: 10,
      maxSeconds: intFromEnv(env, 'DEVDIGEST_MAX_WAIT_SECONDS', 900, 10, 3600),
    },
    pollAfterSeconds: 30,
    outputBudgetChars: {
      concise: intFromEnv(env, 'DEVDIGEST_BUDGET_CONCISE_CHARS', 8_000, 500, 200_000),
      full: intFromEnv(env, 'DEVDIGEST_BUDGET_FULL_CHARS', 24_000, 500, 200_000),
    },
  };
}
