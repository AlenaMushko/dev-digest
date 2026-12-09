/**
 * DEMO ONLY — deliberately flawed sample used to show PR Risk Brief and the
 * review agents on a small diff. Not imported anywhere. DO NOT MERGE.
 */

export interface Db {
  query(sql: string): Promise<{ rows: Array<{ id: string; title: string }> }>;
}

// CRITICAL (planted): user input is concatenated into SQL → SQL injection.
export async function searchDishes(db: Db, term: string) {
  const res = await db.query(`SELECT id, title FROM dish WHERE title ILIKE '%${term}%'`);
  return res.rows;
}

// NON-CRITICAL (planted): off-by-one — the last page item is dropped.
export function paginate<T>(items: T[], page: number, size = 20): T[] {
  const start = page * size;
  return items.slice(start, start + size - 1);
}

// NON-CRITICAL (planted): missing await — the caller gets a Promise, errors are lost.
export async function likeDish(db: Db, id: string) {
  db.query(`UPDATE dish SET likes = likes + 1 WHERE id = '${id}'`);
  return { ok: true };
}

// NON-CRITICAL (planted): unused parameter and dead branch.
export function formatTitle(title: string, _locale?: string): string {
  if (title.length > 80 && false) return title.slice(0, 80);
  return title.trim();
}
