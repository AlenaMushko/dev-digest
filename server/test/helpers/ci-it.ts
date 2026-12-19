import { describe } from 'vitest';
import { AssertionError } from 'node:assert';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { SecretsProvider } from '@devdigest/shared';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/platform/config.js';
import { seed } from '../../src/db/seed.js';
import * as t from '../../src/db/schema.js';
import { startPg, dockerAvailable, type PgFixture } from './pg.js';
import { FakeCiGitHub, SENTINEL_GH_TOKEN, REPO, REPO_ID, HEAD_SHA, BASE_SHA } from './ci.js';

export { dockerAvailable };
export const hasDocker = await dockerAvailable();
export const describeDocker: typeof describe = hasDocker ? describe : (describe.skip as typeof describe);

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

export class MapSecrets implements SecretsProvider {
  constructor(private m: Record<string, string | undefined>) {}
  async get(key: string) {
    return this.m[key];
  }
}

export interface CiWorld {
  pg: PgFixture;
  workspaceId: string;
  db: PgFixture['handle']['db'];
}

export async function startCiWorld(): Promise<CiWorld> {
  const pg = await startPg();
  await seed(pg.handle.db);
  const [ws] = await pg.handle.db.select().from(t.workspaces);
  return { pg, workspaceId: ws!.id, db: pg.handle.db };
}

export async function ciApp(w: CiWorld, gh: FakeCiGitHub, secrets: Record<string, string | undefined> = { GITHUB_TOKEN: SENTINEL_GH_TOKEN }) {
  return buildApp({
    config: config(),
    db: w.db,
    overrides: { github: gh, secrets: new MapSecrets(secrets) },
  });
}

let seq = 0;
export async function seedRepo(w: CiWorld, fullName = REPO, workspaceId = w.workspaceId) {
  const [owner, name] = fullName.split('/') as [string, string];
  const [r] = await w.db.insert(t.repos).values({ workspaceId, owner, name, fullName }).onConflictDoNothing().returning();
  return r;
}

export interface SeedAgent {
  name?: string;
  provider?: 'openai' | 'openrouter' | 'anthropic';
  ciFailOn?: 'never' | 'critical' | 'warning' | 'any';
  skills?: { name: string; body: string }[];
}
export async function seedAgent(w: CiWorld, o: SeedAgent = {}) {
  const [a] = await w.db
    .insert(t.agents)
    .values({
      workspaceId: w.workspaceId,
      name: o.name ?? `Security Reviewer ${seq++}`,
      provider: o.provider ?? 'openai',
      model: 'gpt-4.1',
      systemPrompt: 'Review for security.',
      ciFailOn: o.ciFailOn ?? 'critical',
    })
    .returning();
  let order = 0;
  for (const s of o.skills ?? [{ name: 'owasp-top-10', body: '# OWASP' }]) {
    const [sk] = await w.db
      .insert(t.skills)
      .values({ workspaceId: w.workspaceId, name: `${s.name}-${seq++}`.replace(/-\d+$/, ''), description: 'd', type: 'rubric', source: 'manual', body: s.body })
      .onConflictDoNothing()
      .returning();
    const skill = sk ?? (await w.db.select().from(t.skills).where(eq(t.skills.name, s.name)))[0]!;
    await w.db.insert(t.agentSkills).values({ agentId: a!.id, skillId: skill.id, order: order++ });
  }
  return a!;
}

export const exportBody = (over: Record<string, unknown> = {}) => ({
  repo: REPO,
  target: 'gha',
  action: 'open_pr',
  post_as: 'github_review',
  triggers: ['opened', 'synchronize'],
  base: 'main',
  ...over,
});

/**
 * Error responses expose only `.error`; reading any success field of one fails with an
 * AssertionError that names the HTTP status. A test that expects a payload therefore
 * fails by assertion, not with an incidental TypeError.
 */
function guarded(status: number, body: any): any {
  if (status < 400 || body === null || typeof body !== 'object') return body;
  return new Proxy(body, {
    get(target, prop, recv) {
      if (prop === 'error' || typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return Reflect.get(target, prop, recv);
      throw new AssertionError({ message: `expected a success payload (field "${String(prop)}") but got HTTP ${status}: ${JSON.stringify(target)}` });
    },
  });
}
export async function post(app: FastifyInstance, url: string, payload: unknown = {}) {
  const res = await app.inject({ method: 'POST', url, payload: payload as object });
  let json: any = null;
  try { json = res.json(); } catch { /* binary body */ }
  return { status: res.statusCode, json: guarded(res.statusCode, json), raw: res.rawPayload, headers: res.headers };
}
export async function get(app: FastifyInstance, url: string) {
  const res = await app.inject({ method: 'GET', url });
  let json: any = null;
  try { json = res.json(); } catch { /* */ }
  return { status: res.statusCode, json: guarded(res.statusCode, json) };
}
export const errCode = (r: { json: any }) => r.json?.error?.code;
/** Asserts a 2xx and returns the body. */
export function okJson(r: { status: number; json: any }) {
  if (r.status >= 300) throw new AssertionError({ message: `expected 2xx but got ${r.status}: ${JSON.stringify(r.json)}` });
  return r.json;
}

export async function seedInstallation(w: CiWorld, agentId: string, over: Partial<typeof t.ciInstallations.$inferInsert> = {}) {
  const [row] = await w.db
    .insert(t.ciInstallations)
    .values({
      agentId,
      workspaceId: w.workspaceId,
      repo: REPO,
      repoGithubId: REPO_ID,
      targetType: 'gha',
      status: 'pending_pr',
      baseBranch: 'main',
      branch: 'devdigest/ci',
      options: { triggers: ['opened', 'synchronize'], post_as: 'github_review', target: 'gha' },
      agentSlug: 'security-reviewer',
      exportedFiles: {},
      ...over,
    })
    .returning();
  return row!;
}
export { HEAD_SHA, BASE_SHA, REPO, REPO_ID };
