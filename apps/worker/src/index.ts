import { pool } from "./db.js";
import { processOne } from "./queue.js";

const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_MS || 500);
let running = true;

console.log(`[worker] started, polling tasks every ${POLL_INTERVAL_MS}ms`);

async function loop() {
  while (running) {
    try {
      const didWork = await processOne();
      if (!didWork) await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    } catch (err) {
      console.error("[worker] loop error:", err);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const shutdown = async () => {
  running = false;
  console.log("[worker] shutting down");
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

void loop();
