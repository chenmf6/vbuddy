import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const repoRoot = process.cwd();

function loadEnv() {
  // Cloudflare Workers 注入运行时 env，无 .env 文件，跳过 fs 读取
  if (process.env.VBUDDY_RUNTIME === "cloudflare") return;
  try {
    const content = readFileSync(join(repoRoot, ".env"), "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) {
        const key = m[1]!;
        const val = m[2] ?? "";
        if (!process.env[key]) {
          process.env[key] = val.replace(/^["']|["']$/g, "");
        }
      }
    }
  } catch {
    // .env 可选
  }
}

loadEnv();

// DATABASE_URL 用于本地 / Fastify / Worker 容器的全局 pool；Cloudflare Workers 请求内
// 改由 cfHyperdriveUrl() 惰性读取 Hyperdrive 连接串并新建 pg.Client（见文件下方）。
// OpenNext Cloudflare 经 AsyncLocalStorage 暴露 binding 于 Symbol.for("__cloudflare-context__").env，
// 原生 Worker 则直接挂 globalThis.HYPERDRIVE；二者在模块顶层都读不到，仅请求内有效。
type HyperdriveBinding = { connectionString?: string };
const cfContext = (
  globalThis as unknown as Record<
    symbol,
    { env?: { HYPERDRIVE?: HyperdriveBinding } } | undefined
  >
)[Symbol.for("__cloudflare-context__")];
const hyperdriveUrl =
  cfContext?.env?.HYPERDRIVE?.connectionString ||
  (
    globalThis as typeof globalThis & { HYPERDRIVE?: HyperdriveBinding }
  ).HYPERDRIVE?.connectionString;

export const DATABASE_URL =
  hyperdriveUrl ||
  process.env.DATABASE_URL ||
  "postgres://vbuddy:vbuddy@localhost:5432/vbuddy";

// 托管 PG（Supabase / Neon / Hyperdrive）默认需 SSL；本地 PG 保持明文
const isManagedDb =
  process.env.PGSSL === "1" ||
  /supabase|pooler|neon\.tech|render\.com|railway\.app|hyperdrive/i.test(DATABASE_URL);
const ssl = isManagedDb ? { rejectUnauthorized: false } : undefined;
const poolMax = Number(process.env.PG_POOL_MAX || (isManagedDb ? 5 : 10));

export const API_PORT = Number(process.env.API_PORT || 4000);
export const DEMO_USER_ID =
  process.env.DEMO_USER_ID || "00000000-0000-4000-8000-000000000001";
export const STORAGE_BACKEND = process.env.STORAGE_BACKEND || "local";
export const SUPABASE_URL = process.env.SUPABASE_URL || "";
export const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || "";
export const SUPABASE_STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || "vbuddy-assets";

export const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl, max: poolMax });

// OpenNext Cloudflare 用 AsyncLocalStorage 注入 context，仅请求内可读；
// 必须在 query/withTransaction 调用时惰性读取 Hyperdrive 连接串，模块顶层求值恒为 undefined。
// 命中时每请求新建 pg.Client（Hyperdrive 负责底层源库连接池），不跨请求复用 driver 级 pool。
export function cfHyperdriveUrl(): string | undefined {
  const ctx = (
    globalThis as unknown as Record<
      symbol,
      { env?: { HYPERDRIVE?: HyperdriveBinding } } | undefined
    >
  )[Symbol.for("__cloudflare-context__")];
  return (
    ctx?.env?.HYPERDRIVE?.connectionString ||
    (globalThis as typeof globalThis & { HYPERDRIVE?: HyperdriveBinding }).HYPERDRIVE
      ?.connectionString
  );
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const hurl = cfHyperdriveUrl();
  if (hurl) {
    const client = new pg.Client({ connectionString: hurl });
    await client.connect();
    try {
      const res = await client.query<T>(text, params);
      return res.rows;
    } finally {
      await client.end();
    }
  }
  const res = await pool.query<T>(text, params);
  return res.rows;
}

export async function withTransaction<T>(
  fn: (client: pg.Client) => Promise<T>
): Promise<T> {
  const hurl = cfHyperdriveUrl();
  if (hurl) {
    const client = new pg.Client({ connectionString: hurl });
    await client.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      await client.end();
    }
  }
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
