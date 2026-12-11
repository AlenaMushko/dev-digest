import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';

/**
 * No-DB: an unreachable database makes any DB-backed route fail with a driver
 * error. The 5xx envelope must stay generic (drizzle's "Failed query: … params: …"
 * text reached the studio toast before), while the real error is only logged.
 */
const config = loadConfig({
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:secret-pw@127.0.0.1:1/nodb',
} as NodeJS.ProcessEnv);

describe('error handler (5xx)', () => {
  it('does not leak driver/SQL details to the client', async () => {
    const app = await buildApp({ config });
    const res = await app.inject({
      method: 'GET',
      url: '/repos/7051a26a-7094-4eae-92b6-9aa7b51c1db4/onboarding',
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(res.json()).toEqual({ error: { code: 'internal_error', message: 'Internal error' } });
    expect(res.body).not.toMatch(/Failed query|params:|ECONNREFUSED|secret-pw|127\.0\.0\.1/);
    await app.close();
  });
});
