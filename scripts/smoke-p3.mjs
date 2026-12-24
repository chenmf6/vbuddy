/**
 * P3 稳定性与可观测验收脚本（S6 / S7a / S7c / 并发压测）
 *
 * 隔离策略：独立测试库 vbuddy_p3test + 独立 API 端口 4011，
 * 不干扰主服务（4000/3000）与主库 vbuddy。
 * 用法：在 vbuddy 仓库根目录执行 `node scripts/smoke-p3.mjs`
 */
import { spawn, execFileSync } from "node:child_process";
import pg from "pg";

const ROOT = process.cwd();
const TEST_DB = "vbuddy_p3test";
const ADMIN_URL = "postgres://vbuddy:vbuddy@localhost:5432/postgres";
const DATABASE_URL = `postgres://vbuddy:vbuddy@localhost:5432/${TEST_DB}`;
const API_PORT = "4011";
const BASE = `http://127.0.0.1:${API_PORT}`;
const children = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
};
const log = (...args) => console.log("[p3]", ...args);

function spawnProc(cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  child.stdout.on("data", (d) => {
    const s = d.toString().trim();
    if (s) log(`[${extraEnv.__tag ?? "proc"}]`, s.slice(0, 200));
  });
  child.stderr.on("data", (d) => {
    const s = d.toString().trim();
    if (s) log(`[${extraEnv.__tag ?? "proc"} err]`, s.slice(0, 200));
  });
  return child;
}

async function killAll() {
  for (const c of children) {
    if (!c.killed && c.exitCode === null) {
      c.kill("SIGKILL");
    }
  }
  children.clear();
  await sleep(200);
}

async function waitHealth(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error("API health timeout");
}

async function waitFor(pred, label, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await pred()) return;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const get = (p) => fetch(`${BASE}${p}`).then((r) => r.json());
const post = (p, body) =>
  fetch(`${BASE}${p}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  }).then((r) => r.json());

function startWorker(env = {}) {
  return spawnProc(process.execPath, ["apps/worker/dist/index.js"], {
    DATABASE_URL,
    API_BASE: BASE,
    WORKER_POLL_MS: "150",
    __tag: "worker",
    ...env,
  });
}

async function dbQuery(sql, params = []) {
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows;
  } finally {
    await c.end();
  }
}

function setupDb() {
  const psql = [
    "compose", "exec", "-T", "postgres", "psql", "-U", "vbuddy", "-d", "postgres",
    "-c", `DROP DATABASE IF EXISTS ${TEST_DB}`,
    "-c", `CREATE DATABASE ${TEST_DB}`,
  ];
  execFileSync("docker", psql, { cwd: ROOT, stdio: "pipe" });
  execFileSync(process.execPath, ["scripts/migrate.mjs"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL },
    stdio: "pipe",
  });
  log("test db ready:", TEST_DB);
}

async function createProjectAndSession(title) {
  const created = await post("/projects", { title });
  return { projectId: created.project.id, sessionId: created.sessionId };
}

// ── S6：同 trace_id 多行 span + latency_ms；任务卡片耗时来源 ──
async function testS6() {
  log("== S6 trace spans ==");
  const { projectId, sessionId } = await createProjectAndSession("S6 trace");
  await post(`/sessions/${sessionId}/chat`, {
    text: "一只小红豆在清晨的街道上奔跑，最后跳进一杯冒着热气的咖啡里。",
  });
  await waitFor(async () => {
    const msgs = await get(`/sessions/${sessionId}/messages`);
    return msgs.some((m) => m.role === "assistant");
  }, "assistant message");

  const spans = await get(`/projects/${projectId}/traces`);
  const byTrace = new Map();
  for (const s of spans) {
    const arr = byTrace.get(s.trace_id) ?? [];
    arr.push(s);
    byTrace.set(s.trace_id, arr);
  }
  const agentTrace = [...byTrace.entries()].find(([, arr]) =>
    arr.some((s) => s.name === "agent.turn")
  );
  assert(agentTrace, "agent.turn span exists");
  const [tid, arr] = agentTrace;
  assert(arr.length >= 3, `same trace_id has >=3 spans, got ${arr.length}`);
  assert(
    arr.every((s) => typeof s.latency_ms === "number"),
    "all spans have latency_ms"
  );
  assert(
    arr.some((s) => s.parent_id === arr.find((x) => x.name === "agent.turn")?.id),
    "child spans linked via parent_id"
  );
  log(`S6 OK: trace ${tid.slice(0, 8)} has ${arr.length} spans:`, arr.map((s) => `${s.name}(${s.latency_ms}ms)`).join(", "));
  return { projectId, sessionId };
}

// ── S7a：失败重试（MOCK_FAIL_FIRST=1，指数退避，最终 succeeded）──
async function testS7a() {
  log("== S7a failure retry ==");
  await killAll();
  // 重启 API 保持干净，启动带失败注入的 Worker
  const api = spawnProc(process.execPath, ["apps/server/dist/index.js"], {
    DATABASE_URL, API_PORT, __tag: "api",
  });
  await waitHealth();
  startWorker({ MOCK_FAIL_FIRST: "1" });

  const { projectId } = await createProjectAndSession("S7a retry");
  const canvas = { nodes: [{ id: "shot-1", position: { x: 0, y: 0 }, data: { kind: "storyboard", label: "分镜 1", prompt: "test" } }], edges: [] };
  await dbQuery("UPDATE projects SET canvas_json = $1::jsonb WHERE id = $2", [JSON.stringify(canvas), projectId]);

  const r = await post(`/projects/${projectId}/generate`, { nodeId: "shot-1", type: "image" });
  const taskId = r.task.id;
  await waitFor(async () => {
    const rows = await dbQuery("SELECT status, attempt FROM generation_tasks WHERE id = $1", [taskId]);
    return rows[0]?.status === "succeeded";
  }, "S7a task succeeded", 30000);

  const ev = await dbQuery("SELECT event, detail FROM task_events WHERE task_id = $1 ORDER BY created_at", [taskId]);
  const task = (await dbQuery("SELECT status, attempt, error FROM generation_tasks WHERE id = $1", [taskId]))[0];
  assert(task.attempt >= 2, `attempt incremented (>=2), got ${task.attempt}`);
  const retry = ev.find((e) => e.event === "retry_scheduled");
  assert(retry, "retry_scheduled event exists");
  assert(typeof retry.detail.error === "string" && retry.detail.error.length > 0, "retry event records error");
  assert(retry.detail.backoffSeconds >= 2, "exponential backoff applied");
  log(`S7a OK: attempt=${task.attempt}, backoff=${retry.detail.backoffSeconds}s, events=${ev.map((e) => e.event).join("->")}`);
  void api;
}

// ── S7c：崩溃恢复（假死 Worker + 心跳超时 + recovered 事件）──
async function testS7c() {
  log("== S7c crash recovery ==");
  await killAll();
  spawnProc(process.execPath, ["apps/server/dist/index.js"], {
    DATABASE_URL, API_PORT, __tag: "api",
  });
  await waitHealth();

  // 脆弱 Worker：TTL 2s、心跳关闭、provider 延时 8s → 任务必然超过租约
  const fragile = startWorker({
    WORKER_LEASE_TTL_SECONDS: "2",
    WORKER_HEARTBEAT_MS: "999999",
    MOCK_PROVIDER_DELAY_MS: "8000",
  });

  const { projectId } = await createProjectAndSession("S7c recovery");
  const canvas = { nodes: [{ id: "shot-1", position: { x: 0, y: 0 }, data: { kind: "storyboard", label: "分镜 1", prompt: "test" } }], edges: [] };
  await dbQuery("UPDATE projects SET canvas_json = $1::jsonb WHERE id = $2", [JSON.stringify(canvas), projectId]);

  const r = await post(`/projects/${projectId}/generate`, { nodeId: "shot-1", type: "image" });
  const taskId = r.task.id;
  await waitFor(async () => {
    const rows = await dbQuery("SELECT status, locked_by FROM generation_tasks WHERE id = $1", [taskId]);
    return rows[0]?.status === "running" && Boolean(rows[0]?.locked_by);
  }, "task claimed by fragile worker", 10000);
  log("fragile worker claimed task, simulating crash (SIGKILL)");
  fragile.kill("SIGKILL");
  children.delete(fragile);
  await sleep(300);

  // 新 Worker：TTL 2s，正常心跳，短延时 → 等陈旧租约过期后回收重跑
  startWorker({ WORKER_LEASE_TTL_SECONDS: "2", MOCK_PROVIDER_DELAY_MS: "600" });
  await waitFor(async () => {
    const rows = await dbQuery("SELECT status FROM generation_tasks WHERE id = $1", [taskId]);
    return rows[0]?.status === "succeeded";
  }, "S7c recovered & succeeded", 30000);

  const ev = await dbQuery("SELECT event, detail FROM task_events WHERE task_id = $1 ORDER BY created_at", [taskId]);
  assert(ev.some((e) => e.event === "recovered"), "recovered event exists");
  const task = (await dbQuery("SELECT attempt FROM generation_tasks WHERE id = $1", [taskId]))[0];
  assert(task.attempt >= 2, `re-claimed with attempt>=2, got ${task.attempt}`);
  log(`S7c OK: attempt=${task.attempt}, events=${ev.map((e) => e.event).join("->")}`);
}

// ── 并发压测：3 Worker 抢占 18 个任务，无重复消费 ──
async function testConcurrency() {
  log("== concurrency stress: 3 workers x 18 tasks ==");
  await killAll();
  spawnProc(process.execPath, ["apps/server/dist/index.js"], {
    DATABASE_URL, API_PORT, __tag: "api",
  });
  await waitHealth();
  startWorker();
  startWorker();
  startWorker();

  const { projectId } = await createProjectAndSession("Concurrency");
  const nodes = Array.from({ length: 18 }, (_, i) => ({
    id: `shot-${i + 1}`,
    position: { x: i * 260, y: 0 },
    data: { kind: "storyboard", label: `分镜 ${i + 1}`, prompt: `prompt ${i + 1}` },
  }));
  await dbQuery("UPDATE projects SET canvas_json = $1::jsonb WHERE id = $2", [
    JSON.stringify({ nodes, edges: [] }),
    projectId,
  ]);

  for (let i = 1; i <= 18; i++) {
    await post(`/projects/${projectId}/generate`, { nodeId: `shot-${i}`, type: "image" });
  }
  await waitFor(async () => {
    const rows = await dbQuery(
      "SELECT count(*)::int AS n FROM generation_tasks WHERE project_id = $1 AND status = 'succeeded'",
      [projectId]
    );
    return rows[0].n === 18;
  }, "18 tasks succeeded", 60000);

  const dup = await dbQuery(
    `SELECT task_id, count(*)::int AS n FROM task_events
     WHERE event = 'running' AND task_id IN (SELECT id FROM generation_tasks WHERE project_id = $1)
     GROUP BY task_id HAVING count(*) > 1`,
    [projectId]
  );
  assert(dup.length === 0, `no duplicate 'running' claims, got ${dup.length}`);
  const assets = await dbQuery(
    "SELECT count(*)::int AS n FROM assets WHERE project_id = $1 AND kind = 'frame'",
    [projectId]
  );
  assert(assets[0].n === 18, `18 frame assets, got ${assets[0].n}`);
  log("Concurrency OK: 18/18 succeeded, 18 assets, 0 duplicate claims");
}

try {
  setupDb();
  spawnProc(process.execPath, ["apps/server/dist/index.js"], {
    DATABASE_URL, API_PORT, __tag: "api",
  });
  await waitHealth();
  startWorker();

  await testS6();
  await testS7a();
  await testS7c();
  await testConcurrency();

  log("=== ALL P3 CHECKS PASSED ===");
} catch (err) {
  console.error("[p3] FAILED:", err);
  process.exitCode = 1;
} finally {
  await killAll();
  try {
    execFileSync("docker", [
      "compose", "exec", "-T", "postgres", "psql", "-U", "vbuddy", "-d", "postgres",
      "-c", `DROP DATABASE IF EXISTS ${TEST_DB}`,
    ], { cwd: ROOT, stdio: "pipe" });
    log("test db cleaned");
  } catch (e) {
    log("cleanup warning:", e.message);
  }
}
