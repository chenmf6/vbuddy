import { pool } from "./db.js";
import { processOne } from "./queue.js";

/**
 * 批处理入口（L2：GitHub Actions 定时伪常驻）。
 * 与常驻 index.ts 共用 processOne()，仅替换触发方式：
 * 有预算上限、队列排空即退出，不给 Actions runner 留常驻进程。
 */
const MAX_MS = Number(process.env.WORKER_BATCH_MAX_MS || 180_000);
const MAX_TASKS = Number(process.env.WORKER_BATCH_MAX_TASKS || 50);
const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_MS || 500);

let stopping = false;
const started = Date.now();
let processed = 0;

process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

async function run(): Promise<void> {
  console.log(
    `[batch] started, maxMs=${MAX_MS} maxTasks=${MAX_TASKS} poll=${POLL_INTERVAL_MS}ms`
  );
  try {
    while (!stopping && processed < MAX_TASKS && Date.now() - started < MAX_MS) {
      const didWork = await processOne();
      if (didWork) {
        processed++;
        continue;
      }
      // 队列排空：短等一次确认没有刚入队的任务，再退出
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      if (!(await processOne())) break;
      processed++;
    }
  } catch (err) {
    console.error("[batch] loop error:", err instanceof Error ? err.message : String(err));
  } finally {
    await pool.end().catch(() => {});
    console.log(
      `[batch] done processed=${processed} in ${Date.now() - started}ms ` +
      `(stopping=${stopping} budgetHit=${processed >= MAX_TASKS || Date.now() - started >= MAX_MS})`
    );
  }
}

void run();
