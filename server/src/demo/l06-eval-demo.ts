/**
 * DEMO ONLY — DO NOT MERGE.
 * Synthetic file for the L06 Eval Pipeline walkthrough video.
 * Not imported anywhere and not exposed through any endpoint.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

interface Db {
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
}

const DEMO_UPLOADS_DIR = "/srv/demo-app/uploads";

// VULNERABLE: user input is concatenated into the SQL string (SQL injection).
export async function findDemoUserByName(db: Db, name: string) {
  const sql = "SELECT id, email FROM demo_users WHERE name = '" + name + "'";
  return db.query(sql);
}

// VULNERABLE: unvalidated filename lets "../../etc/passwd" escape the directory (path traversal).
export function readDemoUpload(filename: string): string {
  return readFileSync(DEMO_UPLOADS_DIR + "/" + filename, "utf8");
}

// SAFE: parameterized query, no string concatenation.
export async function findDemoUserById(db: Db, id: number) {
  return db.query("SELECT id, email FROM demo_users WHERE id = $1", [id]);
}

// SAFE: resolved path is verified to stay inside the uploads directory.
export function readDemoUploadSafe(filename: string): string {
  const resolved = path.resolve(DEMO_UPLOADS_DIR, filename);
  if (!resolved.startsWith(DEMO_UPLOADS_DIR + path.sep)) {
    throw new Error("Invalid path");
  }
  return readFileSync(resolved, "utf8");
}
