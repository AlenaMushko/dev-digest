import 'dotenv/config';
import { createDb, type Db } from './client.js';
import * as t from './schema.js';
import { eq, and } from 'drizzle-orm';
import {
  GENERAL_REVIEWER_PROMPT,
  SECURITY_REVIEWER_PROMPT,
  PERFORMANCE_REVIEWER_PROMPT,
} from './seed-prompts.js';
import { seedSkills } from './seed-skills.js';
import { SECURITY_REVIEWER_EVAL_CASES } from './eval-fixtures.js';

/** Default provider/model for the built-in reviewer agents. */
const DEFAULT_PROVIDER = 'openrouter' as const;
const DEFAULT_MODEL = 'deepseek/deepseek-v4-flash';

/**
 * Seed the starter's demo data. Idempotent: re-running upserts the default
 * workspace/user and the demo fixtures.
 *
 * Seeds: default workspace + system user + membership, default settings,
 * demo repo (acme/payments-api), PR #482 with files/commits, a sample review
 * with a few findings, and the three built-in agents (General + Security +
 * Performance), all on the default openrouter/deepseek-v4-flash provider+model.
 *
 * Plus the six M2 demo skills (./seed-skills.ts), three of them attached to
 * Security Reviewer. Eval cases: the curated Security Reviewer gold set (./eval-fixtures.ts). Later
 * milestones populate the other tables (conventions, memory, …) once their features are built — they start empty here.
 */

export const DEFAULT_WORKSPACE_NAME = 'default';
export const SYSTEM_USER_EMAIL = 'you@local';

export async function seed(db: Db): Promise<{ workspaceId: string; userId: string }> {
  // ---- workspace + user (no-auth defaults) ----
  let [ws] = await db
    .select()
    .from(t.workspaces)
    .where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
  if (!ws) {
    [ws] = await db
      .insert(t.workspaces)
      .values({ name: DEFAULT_WORKSPACE_NAME })
      .returning();
  }
  const workspaceId = ws!.id;

  let [user] = await db.select().from(t.users).where(eq(t.users.email, SYSTEM_USER_EMAIL));
  if (!user) {
    [user] = await db
      .insert(t.users)
      .values({ email: SYSTEM_USER_EMAIL, name: 'You' })
      .returning();
  }
  const userId = user!.id;

  await db
    .insert(t.workspaceMembers)
    .values({ workspaceId, userId, role: 'owner' })
    .onConflictDoNothing();

  // ---- default settings ----
  const defaultSettings: Record<string, unknown> = {
    polling_interval_min: 5,
    theme: 'dark',
    density: 'regular',
    sync_to_folder: true,
  };
  for (const [key, value] of Object.entries(defaultSettings)) {
    await db
      .insert(t.settings)
      .values({ workspaceId, userId, key, value })
      .onConflictDoNothing();
  }

  // ---- demo repo (acme/payments-api) ----
  let [repo] = await db
    .select()
    .from(t.repos)
    .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.fullName, 'acme/payments-api')));
  if (!repo) {
    [repo] = await db
      .insert(t.repos)
      .values({
        workspaceId,
        owner: 'acme',
        name: 'payments-api',
        fullName: 'acme/payments-api',
        defaultBranch: 'main',
        clonePath: null,
        createdBy: userId,
      })
      .returning();
  }
  const repoId = repo!.id;

  // ---- PR #482 (rate limiting) ----
  let [pr] = await db
    .select()
    .from(t.pullRequests)
    .where(and(eq(t.pullRequests.repoId, repoId), eq(t.pullRequests.number, 482)));
  if (!pr) {
    [pr] = await db
      .insert(t.pullRequests)
      .values({
        workspaceId,
        repoId,
        number: 482,
        title: 'Add rate limiting to public API endpoints',
        author: 'marisa.koch',
        branch: 'feat/rate-limit-public',
        base: 'main',
        headSha: 'a1b2c3d4e5f6',
        // The seeded files belong to the seeded head: Smart Diff's revision gate needs this proof.
        filesHeadSha: 'a1b2c3d4e5f6',
        additions: 247,
        deletions: 38,
        filesCount: 9,
        status: 'needs_review',
        body: 'Add rate limiting to public API endpoints to prevent abuse from unauthenticated clients.',
      })
      .returning();

    // pr_files (subset)
    await db.insert(t.prFiles).values([
      { prId: pr!.id, path: 'src/middleware/ratelimit.ts', additions: 84, deletions: 0 },
      { prId: pr!.id, path: 'src/api/public/webhooks.ts', additions: 31, deletions: 6 },
      { prId: pr!.id, path: 'src/config.ts', additions: 4, deletions: 0 },
      { prId: pr!.id, path: 'src/api/users.ts', additions: 7, deletions: 2 },
    ]);

    // pr_commits
    await db.insert(t.prCommits).values({
      prId: pr!.id,
      sha: 'a1b2c3d4e5f6',
      message: 'Add token-bucket rate limiter',
      author: 'marisa.koch',
    });

    // a sample review + findings so the PR shows results before the first run
    const [review] = await db
      .insert(t.reviews)
      .values({
        workspaceId,
        prId: pr!.id,
        kind: 'review',
        verdict: 'request_changes',
        summary:
          'Solid middleware approach, but a Stripe secret key is committed in plaintext and the user-list endpoint introduces an N+1 query under the new limiter.',
        score: 61,
        model: 'seed',
        headSha: 'a1b2c3d4e5f6',
      })
      .returning();

    await db.insert(t.findings).values([
      {
        reviewId: review!.id,
        file: 'src/config.ts',
        startLine: 12,
        endLine: 12,
        severity: 'CRITICAL',
        category: 'security',
        title: 'Hardcoded Stripe secret key in commit',
        rationale: 'Line 12 contains a literal `sk_live_` Stripe secret key.',
        suggestion: 'Move to env var and rotate the key immediately.',
        confidence: 0.98,
      },
      {
        reviewId: review!.id,
        file: 'src/api/users.ts',
        startLine: 45,
        endLine: 52,
        severity: 'WARNING',
        category: 'perf',
        title: 'N+1 query in user list endpoint',
        rationale: 'Loop issues one query per user → N+1.',
        suggestion: 'Use a single IN query and group in memory.',
        confidence: 0.86,
      },
    ]);
  }

  // ---- demo repo-intel index for PR #482 (Blast Radius: deterministic fixtures) ----
  // Mirrors the design: rateLimit()/bucketKey() with callers, 3 endpoints, 1 cron.
  // Idempotent: skipped once the repo has an index-state row.
  const [hasIndex] = await db
    .select({ repoId: t.repoIndexState.repoId })
    .from(t.repoIndexState)
    .where(eq(t.repoIndexState.repoId, repoId));
  if (!hasIndex) {
    const sym = (path: string, name: string, line: number, endLine: number) => ({
      repoId, path, name, kind: 'function', line, endLine, exported: true, signature: null, contentHash: 'seed',
    });
    const ref = (fromPath: string, toSymbol: string, line: number, declFile: string) => ({
      repoId, fromPath, toSymbol, line, declFile, contentHash: 'seed',
    });
    const MW = 'src/middleware/ratelimit.ts';
    await db.insert(t.symbols).values([
      sym(MW, 'bucketKey', 5, 20),
      sym(MW, 'rateLimit', 25, 60),
      sym('src/api/public/index.ts', 'publicRouter', 10, 40),
      sym('src/api/public/webhooks.ts', 'webhookHandler', 30, 70),
      sym('src/api/public/health.ts', 'healthCheck', 5, 20),
      sym('src/server.ts', 'app', 80, 100),
      sym('src/jobs/reset-buckets.ts', 'resetBuckets', 1, 15),
    ]);
    await db.insert(t.references).values([
      ref('src/api/public/index.ts', 'rateLimit', 23, MW),
      ref('src/api/public/webhooks.ts', 'rateLimit', 45, MW),
      ref('src/api/public/health.ts', 'rateLimit', 11, MW),
      ref('src/server.ts', 'rateLimit', 88, MW),
      ref(MW, 'bucketKey', 41, MW),
      ref('src/jobs/reset-buckets.ts', 'bucketKey', 8, MW),
    ]);
    const files = [MW, 'src/api/public/index.ts', 'src/api/public/webhooks.ts', 'src/api/public/health.ts', 'src/server.ts', 'src/jobs/reset-buckets.ts'];
    await db.insert(t.fileRank).values(
      files.map((filePath, i) => ({ repoId, filePath, pagerank: 0.5 - i * 0.05, hotness: 0, rank: 0.5 - i * 0.05, percentile: 90 - i * 5 })),
    );
    await db.insert(t.fileFacts).values([
      { repoId, filePath: 'src/api/public/index.ts', endpoints: ['GET /api/public/items'], crons: [] },
      { repoId, filePath: 'src/api/public/webhooks.ts', endpoints: ['POST /api/public/webhooks'], crons: [] },
      { repoId, filePath: 'src/api/public/health.ts', endpoints: ['GET /api/public/health'], crons: [] },
      { repoId, filePath: 'src/server.ts', endpoints: [], crons: ['reset-rate-buckets (hourly)'] },
      { repoId, filePath: 'src/jobs/reset-buckets.ts', endpoints: [], crons: ['reset-rate-buckets (hourly)'] },
    ]);
    await db.insert(t.repoIndexState).values({
      repoId, lastIndexedSha: 'f00dfeed1234', indexerVersion: 2, status: 'full', filesIndexed: files.length,
    });
  }

  // ---- built-in agents (the three starter presets) ----
  // Prompt bodies live in ./seed-prompts.ts (mirrored in docs/agent-prompts/*.md).
  const seedAgents: Array<typeof t.agents.$inferInsert> = [
    {
      workspaceId,
      name: 'General Reviewer',
      description: 'Reviews a PR diff for bugs, correctness, and clarity.',
      provider: DEFAULT_PROVIDER,
      model: DEFAULT_MODEL,
      systemPrompt: GENERAL_REVIEWER_PROMPT,
      enabled: true,
      version: 1,
      createdBy: userId,
    },
    {
      workspaceId,
      name: 'Security Reviewer',
      description: 'Flags secrets, injection, SSRF and the lethal trifecta before merge.',
      provider: DEFAULT_PROVIDER,
      model: DEFAULT_MODEL,
      systemPrompt: SECURITY_REVIEWER_PROMPT,
      enabled: true,
      version: 1,
      createdBy: userId,
    },
    {
      workspaceId,
      name: 'Performance Reviewer',
      description: 'Catches N+1 queries, missing indexes, and hot-path allocations.',
      provider: DEFAULT_PROVIDER,
      model: DEFAULT_MODEL,
      systemPrompt: PERFORMANCE_REVIEWER_PROMPT,
      enabled: true,
      version: 1,
      createdBy: userId,
    },
  ];
  for (const a of seedAgents) {
    const [existing] = await db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, a.name)));
    if (!existing) await db.insert(t.agents).values(a);
  }

  // ---- M2 demo skills (after agents: three attach to Security Reviewer) ----
  await seedSkills(db, workspaceId);

  // ---- curated eval gold set for Security Reviewer (AC-43); skipped per name when present ----
  const [securityAgent] = await db
    .select({ id: t.agents.id })
    .from(t.agents)
    .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'Security Reviewer')));
  if (securityAgent) {
    await db
      .insert(t.evalCases)
      .values(
        SECURITY_REVIEWER_EVAL_CASES.map((c) => ({
          workspaceId,
          ownerKind: 'agent' as const,
          ownerId: securityAgent.id,
          name: c.name,
          inputDiff: c.input_diff,
          inputFiles: c.input_files,
          inputMeta: c.input_meta,
          expectedOutput: c.expected_output,
          notes: c.notes,
        })),
      )
      .onConflictDoNothing();
  }

  return { workspaceId, userId };
}

// CLI entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const handle = createDb(url);
  seed(handle.db)
    .then(async (r) => {
      console.log('✓ seeded', r);
      await handle.close();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('✗ seed failed:', err);
      await handle.close();
      process.exit(1);
    });
}
