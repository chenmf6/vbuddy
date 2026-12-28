import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

const repoRoot = process.cwd();

function loadEnv() {
  if (process.env.VBUDDY_RUNTIME === "cloudflare") return;
  try {
    const content = readFileSync(join(repoRoot, ".env"), "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) {
        const key = m[1]!;
        const val = m[2] ?? "";
        if (!process.env[key]) process.env[key] = val.replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    // .env 可选
  }
}

loadEnv();

export const DATABASE_URL =
  process.env.DATABASE_URL || "postgres://vbuddy:vbuddy@localhost:5432/vbuddy";
export const API_BASE = process.env.API_BASE || "http://localhost:4000";
export const STORAGE_DIR = process.env.STORAGE_DIR || resolve(repoRoot, "storage/assets");
export const STORAGE_BACKEND = process.env.STORAGE_BACKEND || "local";
export const SUPABASE_URL = process.env.SUPABASE_URL || "";
export const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || "";
export const SUPABASE_STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "vbuddy-assets";
export const WORKER_ID = `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

const isManagedDb =
  process.env.PGSSL === "1" ||
  /supabase|pooler|neon\.tech|render\.com|railway\.app/i.test(DATABASE_URL);
const ssl = isManagedDb ? { rejectUnauthorized: false } : undefined;
const poolMax = Number(process.env.PG_POOL_MAX || (isManagedDb ? 5 : 10));

export const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl, max: poolMax });

export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
