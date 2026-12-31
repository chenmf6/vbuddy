import type { AssetKind, CanvasDocument, TaskStatus, TaskType } from "@vbuddy/shared";
import { API_BASE, WORKER_ID, withTransaction } from "./db.js";
import { runProvider, type ProviderJob } from "./providers.js";

export interface WorkerTask extends ProviderJob {
  status: TaskStatus;
  asset_id: string | null;
  idempotency_key: string;
  max_attempts: number;
  error: string | null;
  locked_by: string | null;
  heartbeat_at: string | null;
  run_after: string;
}

interface ProjectCanvasRow {
  canvas_json: CanvasDocument;
}

export interface NotifyPayload {
  projectId: string;
  taskId: string;
  status: TaskStatus;
  assetUri?: string;
  traceId: string;
  error?: string;
}

/** 心跳续约：长任务执行期间定期刷新 lease，防止被判定僵死而重复抢占 */
export function startHeartbeat(taskId: string): () => void {
  const intervalMs = Number(process.env.WORKER_HEARTBEAT_MS || 5000);
  const timer = setInterval(() => {
    void (async () => {
      try {
        await withTransaction(async (client) => {
          await client.query(
            `UPDATE generation_tasks
             SET heartbeat_at = now()
             WHERE id = $1 AND status = 'running' AND locked_by = $2`,
            [taskId, WORKER_ID]
          );
        });
      } catch (err) {
        console.warn(`[worker] heartbeat failed task=${taskId}:`, err instanceof Error ? err.message : String(err));
      }
    })();
  }, intervalMs);
  return () => clearInterval(timer);
}

/** 原子抢占：pending 到期任务 + heartbeat 超时的僵死 running 任务，SKIP LOCKED 无重复消费 */
export async function claimTask(): Promise<WorkerTask | null> {
  // 租约 TTL 秒数可配：默认 30s，S7c 崩溃恢复压测时可缩短
  const staleSeconds = Number(process.env.WORKER_LEASE_TTL_SECONDS || 30);
  const rows = await withTransaction(async (client) => {
    const res = await client.query<WorkerTask & { prev_status?: string }>(
      `WITH picked AS (
         SELECT id, status FROM generation_tasks
         WHERE (status = 'pending' AND run_after <= now())
            OR (status = 'running' AND heartbeat_at < now() - ($1 * interval '1 second'))
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE generation_tasks t
       SET status = 'running', locked_by = $2, heartbeat_at = now(),
           attempt = t.attempt + 1, error = NULL, updated_at = now()
       FROM picked
       WHERE t.id = picked.id
       RETURNING t.*, picked.status AS prev_status`,
      [staleSeconds, WORKER_ID]
    );
    const task = res.rows[0];
    if (task) {
      await client.query(
        `INSERT INTO task_events (task_id, event, detail) VALUES ($1, 'running', $2::jsonb)`,
        [task.id, JSON.stringify({ workerId: WORKER_ID, attempt: task.attempt })]
      );
      if (task.prev_status === "running") {
        await client.query(
          `INSERT INTO task_events (task_id, event, detail) VALUES ($1, 'recovered', $2::jsonb)`,
          [task.id, JSON.stringify({ workerId: WORKER_ID, reason: "heartbeat_timeout" })]
        );
      }
    }
    return res.rows;
  });
  return rows[0] ?? null;
}

/** 单事务：资产版本快照 + 画布更新 + 任务成功 + 事件日志 */
export async function completeTask(
  task: WorkerTask,
  result: { uri: string; provider: string; bytes: number },
  durationMs: number
): Promise<NotifyPayload> {
  const startedAt = Date.now();
  const kind: AssetKind = task.type === "image" ? "frame" : "video";
  const sourceNodeId = String(task.payload.nodeId ?? "");
  const nodeId = String((task.payload.targetNodeId ?? sourceNodeId) || task.id);
  const pos = task.payload.position as { x: number; y: number } | undefined;

  const payload = await withTransaction(async (client) => {
    const cur = await client.query<{ locked_by: string | null }>(
      "SELECT locked_by FROM generation_tasks WHERE id = $1 FOR UPDATE",
      [task.id]
    );
    if (cur.rows[0]?.locked_by !== WORKER_ID) {
      throw new Error(`task ${task.id} lease lost before completion`);
    }

    const proj = await client.query<ProjectCanvasRow>(
      "SELECT canvas_json FROM projects WHERE id = $1 FOR UPDATE",
      [task.project_id]
    );
    const canvas: CanvasDocument = proj.rows[0]?.canvas_json ?? { nodes: [], edges: [] };

    const ver = await client.query<{ next_version: number }>(
      "SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM assets WHERE project_id = $1 AND node_id = $2",
      [task.project_id, nodeId]
    );
    const version = ver.rows[0]?.next_version ?? 1;

    const prev = await client.query<{ id: string }>(
      "SELECT id FROM assets WHERE project_id = $1 AND node_id = $2 AND version = $3",
      [task.project_id, nodeId, version - 1]
    );
    const parentId = version > 1 ? (prev.rows[0]?.id ?? null) : null;

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO assets (project_id, kind, node_id, version, uri, parent_id, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING id`,
      [
        task.project_id,
        kind,
        nodeId,
        version,
        result.uri,
        parentId,
        JSON.stringify({ provider: result.provider, bytes: result.bytes, durationMs, taskId: task.id }),
      ]
    );
    const assetId = inserted.rows[0]!.id;

    const idx = canvas.nodes.findIndex((n) => n.id === nodeId);
    if (idx >= 0) {
      const node = canvas.nodes[idx]!;
      canvas.nodes[idx] = {
        ...node,
        data: { ...node.data, assetId, version, uri: result.uri },
      };
    } else {
      canvas.nodes.push({
        id: nodeId,
        position: pos ?? { x: 320, y: 120 },
        data: {
          kind,
          label: `${kind === "frame" ? "关键帧" : "视频"} · ${String(task.payload.label ?? sourceNodeId)}`,
          prompt: String(task.payload.prompt ?? ""),
          assetId,
          version,
          uri: result.uri,
        },
      });
      if (sourceNodeId) {
        const edgeId = `e-${sourceNodeId}-${nodeId}`;
        if (!canvas.edges.some((e) => e.id === edgeId)) {
          canvas.edges.push({ id: edgeId, source: sourceNodeId, target: nodeId });
        }
      }
    }

    await client.query(
      "UPDATE projects SET canvas_json = $2::jsonb, updated_at = now() WHERE id = $1",
      [task.project_id, JSON.stringify(canvas)]
    );

    await client.query(
      `UPDATE generation_tasks
       SET status = 'succeeded', asset_id = $2, locked_by = NULL, heartbeat_at = NULL,
           error = NULL, updated_at = now()
       WHERE id = $1`,
      [task.id, assetId]
    );

    await client.query(
      `INSERT INTO task_events (task_id, event, detail) VALUES ($1, 'succeeded', $2::jsonb)`,
      [task.id, JSON.stringify({ uri: result.uri, provider: result.provider, durationMs, version })]
    );

    await client.query(
      `INSERT INTO trace_spans (trace_id, name, input, output, latency_ms, status)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, 'ok')`,
      [
        String(task.payload.traceId ?? task.id),
        `task.${task.type}`,
        JSON.stringify({ nodeId: sourceNodeId, targetNodeId: nodeId, attempt: task.attempt }),
        JSON.stringify({ uri: result.uri, provider: result.provider, version, bytes: result.bytes }),
        Date.now() - startedAt,
      ]
    );

    return {
      projectId: task.project_id,
      taskId: task.id,
      status: "succeeded" as TaskStatus,
      assetUri: result.uri,
      traceId: String(task.payload.traceId ?? ""),
    };
  });

  console.log(
    `[worker] succeeded task=${task.id} type=${task.type} node=${nodeId} in ${Date.now() - startedAt}ms (provider ${durationMs}ms)`
  );
  return payload;
}

/** 失败：指数退避重试（2^attempt 秒），超过 max_attempts 置 failed */
export async function failTask(task: WorkerTask, error: unknown): Promise<NotifyPayload> {
  const message = error instanceof Error ? error.message : String(error);
  const payload = await withTransaction(async (client) => {
    const cur = await client.query<{ locked_by: string | null }>(
      "SELECT locked_by FROM generation_tasks WHERE id = $1 FOR UPDATE",
      [task.id]
    );
    if (cur.rows[0]?.locked_by !== WORKER_ID) {
      throw new Error(`task ${task.id} lease lost before failure recording`);
    }

    const willRetry = task.attempt < task.max_attempts;
    const backoffSeconds = Math.min(30, Math.pow(2, task.attempt));
    const status: TaskStatus = willRetry ? "pending" : "failed";

    await client.query(
      `UPDATE generation_tasks
       SET status = $2, error = $3, locked_by = NULL, heartbeat_at = NULL,
           run_after = now() + ($4 * interval '1 second'), updated_at = now()
       WHERE id = $1`,
      [task.id, status, message.slice(0, 1000), willRetry ? backoffSeconds : 0]
    );

    await client.query(
      `INSERT INTO task_events (task_id, event, detail) VALUES ($1, $2, $3::jsonb)`,
      [task.id, willRetry ? "retry_scheduled" : "failed", JSON.stringify({ error: message, backoffSeconds, attempt: task.attempt })]
    );

    return {
      projectId: task.project_id,
      taskId: task.id,
      status,
      traceId: String(task.payload.traceId ?? ""),
      error: message,
    };
  });

  console.log(`[worker] ${payload.status} task=${task.id} attempt=${task.attempt} error=${message}`);
  return payload;
}

export async function notifyServer(payload: NotifyPayload): Promise<void> {
  try {
    const url = `${API_BASE.replace(/\/$/, "")}/internal/task-event`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.warn(`[worker] notify server HTTP ${res.status}: ${url}`);
    }
  } catch (err) {
    console.warn("[worker] notify server failed:", err instanceof Error ? err.message : String(err));
  }
}

export async function processOne(): Promise<boolean> {
  const task = await claimTask();
  if (!task) return false;
  const started = Date.now();
  console.log(`[worker] claimed task=${task.id} type=${task.type} attempt=${task.attempt}`);
  const stopHeartbeat = startHeartbeat(task.id);
  try {
    const result = await runProvider(task);
    const payload = await completeTask(task, result, Date.now() - started);
    await notifyServer(payload);
  } catch (err) {
    const payload = await failTask(task, err);
    await notifyServer(payload);
  } finally {
    stopHeartbeat();
  }
  return true;
}

export type { TaskType };
