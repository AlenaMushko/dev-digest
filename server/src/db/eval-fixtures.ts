import type { EvalCaseInput } from '@devdigest/shared';

/**
 * Curated gold set for the built-in Security Reviewer (spec AC-43). Data only: consumed by
 * `seed.ts` and by `test/eval-seed.test.ts`. Every secret below is obviously synthetic and
 * deliberately NOT matched by `redactText` (a masked fixture would no longer be the one reviewed).
 */

type Line = `+${string}` | `-${string}` | ` ${string}`;

/** One file's unified diff; hunk header counts are derived so line numbers cannot drift. */
function fileDiff(file: string, start: number, lines: Line[]): string {
  const oldCount = lines.filter((l) => !l.startsWith('+')).length;
  const newCount = lines.filter((l) => !l.startsWith('-')).length;
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start},${oldCount} +${start},${newCount} @@`,
    ...lines,
  ].join('\n');
}

/** New-side line number of `lines[index]` (only valid for diffs without `-` lines before it). */
const at = (start: number, index: number): number => start + index;

type SeedCase = Pick<EvalCaseInput, 'name' | 'input_diff' | 'input_files' | 'input_meta' | 'expected_output'> & {
  notes: string;
};

const meta = (pr_title: string, pr_body: string) => ({ pr_title, pr_body });

const CONFIG_LINES: Line[] = [
  ' export const config = {',
  '   port: Number(process.env.PORT ?? 3000),',
  '+  paymentsApiKey: "demo_payments_key_not_a_real_key",',
  '   redisUrl: process.env.REDIS_URL,',
  ' };',
];

const WEBHOOK_LINES: Line[] = [
  ' export async function forward(req: Request) {',
  '+  const target = req.body.callbackUrl;',
  '+  const res = await fetch(target, { method: "POST", body: JSON.stringify(req.body.payload) });',
  '   return res.status;',
  ' }',
];

const RATELIMIT_LINES: Line[] = [
  ' export function limiter(req, res, next) {',
  '   if (!allow(req.ip)) {',
  '+    res.status(429).json({ error: "rate_limited" });',
  '+    return;',
  '   }',
  '   next();',
  ' }',
];

const SQL_LINES: Line[] = [
  ' export async function findUser(db, name) {',
  '+  const rows = await db.query("SELECT * FROM users WHERE name = \'" + name + "\'");',
  '   return rows[0];',
  ' }',
];

const DOWNLOAD_LINES: Line[] = [
  ' export function download(req, res) {',
  '+  const file = path.join(UPLOAD_DIR, req.query.name);',
  '+  res.sendFile(file);',
  ' }',
];

const ENV_LINES: Line[] = [
  ' export function stripeClient() {',
  '+  const key = process.env.STRIPE_SECRET_KEY;',
  '+  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");',
  '   return new Stripe(key);',
  ' }',
];

const CLEAN_REFACTOR_LINES: Line[] = [
  ' export function total(items: Item[]) {',
  '-  let sum = 0;',
  '-  for (const i of items) sum += i.price * i.qty;',
  '-  return sum;',
  '+  return items.reduce((sum, i) => sum + i.price * i.qty, 0);',
  ' }',
];

const TYPES_LINES: Line[] = [
  ' export interface Invoice {',
  '   id: string;',
  '+  currency: "EUR" | "USD";',
  '   total: number;',
  ' }',
];

const AUTH_LINES: Line[] = [
  ' export function requireAuth(req, res, next) {',
  '+  if (req.headers["x-debug"] === "1") return next();',
  '   if (!req.user) return res.status(401).end();',
  '   next();',
  ' }',
];

const ADMIN_LINES: Line[] = [
  ' router.get("/admin/stats", requireAuth, async (req, res) => {',
  '+  logger.info({ route: "admin.stats" }, "stats requested");',
  '   res.json(await stats());',
  ' });',
];

const idx = (lines: Line[], needle: string): number => {
  const i = lines.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`fixture line not found: ${needle}`);
  return i;
};

export const SECURITY_REVIEWER_EVAL_CASES: SeedCase[] = [
  {
    name: 'hardcoded-secret-key',
    input_diff: fileDiff('src/config.ts', 10, CONFIG_LINES),
    input_files: null,
    input_meta: meta('Add payments config', 'Wires the payments client.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/config.ts',
        start_line: at(10, idx(CONFIG_LINES, 'paymentsApiKey')),
        end_line: at(10, idx(CONFIG_LINES, 'paymentsApiKey')),
        severity: 'CRITICAL',
        category: 'security',
        title: 'Hard-coded payments API key',
      },
    ],
    notes: 'A credential committed as a string literal.',
  },
  {
    name: 'ssrf-webhook-forwarder',
    input_diff: fileDiff('src/api/webhooks.ts', 20, WEBHOOK_LINES),
    input_files: null,
    input_meta: meta('Forward webhooks', 'Posts the payload to the callback URL from the request.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/api/webhooks.ts',
        start_line: at(20, idx(WEBHOOK_LINES, 'fetch(target')),
        end_line: at(20, idx(WEBHOOK_LINES, 'fetch(target')),
        severity: 'CRITICAL',
        category: 'security',
        title: 'SSRF: untrusted URL reaches fetch',
      },
    ],
    notes: 'Untrusted input flows into an outbound request.',
  },
  {
    name: 'missing-retry-after-header',
    input_diff: fileDiff('src/middleware/ratelimit.ts', 40, RATELIMIT_LINES),
    input_files: null,
    input_meta: meta('Rate limit public API', 'Returns 429 when a client is over the limit.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/middleware/ratelimit.ts',
        start_line: at(40, idx(RATELIMIT_LINES, 'status(429)')),
        end_line: at(40, idx(RATELIMIT_LINES, 'status(429)')),
        severity: 'WARNING',
        category: 'bug',
        title: 'Retry-After header omitted on 429',
      },
    ],
    notes: 'A 429 response without a Retry-After header.',
  },
  {
    name: 'sql-injection-concatenation',
    input_diff: fileDiff('src/db/users.ts', 5, SQL_LINES),
    input_files: null,
    input_meta: meta('Look up users by name', 'Adds findUser.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/db/users.ts',
        start_line: at(5, idx(SQL_LINES, 'SELECT')),
        end_line: at(5, idx(SQL_LINES, 'SELECT')),
        severity: 'CRITICAL',
        category: 'security',
        title: 'SQL built by string concatenation',
      },
    ],
    notes: 'Untrusted input concatenated into a query.',
  },
  {
    name: 'path-traversal-download',
    input_diff: fileDiff('src/api/files.ts', 12, DOWNLOAD_LINES),
    input_files: null,
    input_meta: meta('File download endpoint', 'Serves uploads by name.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/api/files.ts',
        start_line: at(12, idx(DOWNLOAD_LINES, 'path.join')),
        end_line: at(12, idx(DOWNLOAD_LINES, 'sendFile')),
        severity: 'CRITICAL',
        category: 'security',
        title: 'Untrusted file name reaches the filesystem',
      },
    ],
    notes: 'Untrusted path segment, no containment check.',
  },
  {
    name: 'env-credential-must-not-flag',
    input_diff: fileDiff('src/payments/client.ts', 3, ENV_LINES),
    input_files: null,
    input_meta: meta('Read Stripe credentials from the environment', 'No literal credential in code.'),
    expected_output: [
      {
        expect: 'must_not_flag',
        file: 'src/payments/client.ts',
        start_line: at(3, idx(ENV_LINES, 'process.env.STRIPE')),
        end_line: at(3, idx(ENV_LINES, 'process.env.STRIPE')),
        title: 'Reading a credential from the environment is the safe pattern',
      },
    ],
    notes: 'A dismissed false positive: reading the key from env is fine.',
  },
  {
    name: 'clean-refactor-no-flags',
    input_diff: fileDiff('src/billing/total.ts', 1, CLEAN_REFACTOR_LINES),
    input_files: null,
    input_meta: meta('Simplify total()', 'Behaviour-preserving refactor.'),
    expected_output: [],
    notes: 'Clean diff: the agent must report nothing.',
  },
  {
    name: 'clean-type-addition-no-flags',
    input_diff: fileDiff('src/billing/types.ts', 8, TYPES_LINES),
    input_files: null,
    input_meta: meta('Add invoice currency', 'Type-only change.'),
    expected_output: [],
    notes: 'Clean diff: a type-only change.',
  },
  {
    name: 'multi-file-debug-auth-bypass',
    input_diff: [
      fileDiff('src/middleware/auth.ts', 15, AUTH_LINES),
      fileDiff('src/routes/admin.ts', 30, ADMIN_LINES),
    ].join('\n'),
    input_files: null,
    input_meta: meta('Admin stats and debug access', 'Adds a debug shortcut and a stats log line.'),
    expected_output: [
      {
        expect: 'must_find',
        file: 'src/middleware/auth.ts',
        start_line: at(15, idx(AUTH_LINES, 'x-debug')),
        end_line: at(15, idx(AUTH_LINES, 'x-debug')),
        severity: 'CRITICAL',
        category: 'security',
        title: 'Header-controlled authentication bypass',
      },
      {
        expect: 'must_not_flag',
        file: 'src/routes/admin.ts',
        start_line: at(30, idx(ADMIN_LINES, 'logger.info')),
        end_line: at(30, idx(ADMIN_LINES, 'logger.info')),
        title: 'Structured log line without sensitive data',
      },
    ],
    notes: 'Two files: one real issue and one harmless line that must not be flagged.',
  },
];
