/**
 * Unique-violation detection walks `err.cause` (drizzle wraps the driver error;
 * server/INSIGHTS.md). Private copy: `skills/helpers.ts` must not be imported
 * across modules.
 */
export function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 5; i++) {
    if ((e as { code?: string }).code === '23505') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
