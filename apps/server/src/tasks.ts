import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type { CanvasDocument, TaskStatus, TaskType } from "@vbuddy/shared";
import { query, withTransaction } from "./db.js";
import { publish } from "./events.js";
import type { ProjectRow } from "./canvas.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
export const STORAGE_DIR = process.env.STORAGE_DIR || resolve(repoRoot, "storage/assets");

interface TaskRow {
  id: string;
  project_id: string;
  asset_id: string | null;
  type: TaskType;
  status: TaskStatus;
  idempotency_key: string;
  attempt: number;
  max_attempts: number;
  payload: Record<string, unknown>;
  error: string | null;
  run_after: string;
  created_at: string;
  updated_at: string;
}

const CONTENT_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export async function registerTaskRoutes(app: FastifyInstance): Promise<void> {
  // 入队：事务内幂等建任务 + 写 pending 事件，SSE 广播
  app.post<{
    Params: { id: string };
    Body: {
      nodeId?: string;
      type?: string;
      targetNodeId?: string;
      idempotencyKey?: string;
      prompt?: string;
    };
  }>("/projects/:id/generate", async (req, reply) => {
    const projectId = req.params.id;
    const nodeId = String(req.body?.nodeId ?? "").trim();
    const type = req.body?.type;
    if (!nodeId || (type !== "image" && type !== "video")) {
      return reply.code(400).send({ error: "nodeId and type(image|video) required" });
    }

    const traceId = randomUUID();
    const result = await withTransaction(async (client) => {
      const proj = await client.query<ProjectRow>(
        "SELECT * FROM projects WHERE id = $1 FOR UPDATE",
        [projectId]
      );
      const project = proj.rows[0];
      if (!project) return null;

      const canvas: CanvasDocument = project.canvas_json ?? { nodes: [], edges: [] };
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node) return undefined;

      const version = node.data.version ?? 1;
      const targetNodeId =
        String(req.body?.targetNodeId ?? "").trim() ||
        `${nodeId}-${type === "image" ? "frame" : "video"}`;
      const idempotencyKey =
        String(req.body?.idempotencyKey ?? "").trim() || `${nodeId}:${type}:v${version}`;
      const payload = {
        nodeId,
        targetNodeId,
        type,
        prompt: String(req.body?.prompt ?? node.data.prompt ?? node.data.label ?? ""),
        label: node.data.label,
        version,
        position: { x: node.position.x + 320, y: node.position.y },
        traceId,
      };

      const inserted = await client.query<TaskRow>(
        `INSERT INTO generation_tasks (project_id, asset_id, type, idempotency_key, payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (project_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [projectId, node.data.assetId ?? null, type, idempotencyKey, JSON.stringify(payload)]
      );
      const task = inserted.rows[0];
      if (!task) {
        // 幂等命中：返回已存在的有效任务，便于前端与验收对齐
        const existing = await client.query<TaskRow>(
          "SELECT * FROM generation_tasks WHERE project_id = $1 AND idempotency_key = $2",
          [projectId, idempotencyKey]
        );
        return { task: existing.rows[0] ?? null, deduplicated: true };
      }

      await client.query(
        `INSERT INTO task_events (task_id, event, detail) VALUES ($1, 'pending', $2::jsonb)`,
        [task.id, JSON.stringify({ nodeId, type, traceId })]
      );
      return { task, deduplicated: false };
    });

    if (result === null) return reply.code(404).send({ error: "project not found" });
    if (result === undefined) return reply.code(404).send({ error: "node not found" });

    if (result.task) {
      publish(projectId, {
        type: "task.status",
        traceId,
        taskId: result.task.id,
        status: "pending",
      });
    }
    return { task: result.task, deduplicated: result.deduplicated, traceId };
  });

  // 任务列表 + 事件流
  app.get<{ Params: { id: string } }>("/projects/:id/tasks", async (req) => {
    const tasks = await query<TaskRow>(
      "SELECT * FROM generation_tasks WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50",
      [req.params.id]
    );
    if (tasks.length === 0) return { tasks: [] };
    const ids = tasks.map((t) => t.id);
    const events = await query<{
      id: string;
      task_id: string;
      event: string;
      detail: Record<string, unknown>;
      created_at: string;
    }>(
      `SELECT * FROM task_events WHERE task_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [ids]
    );
    const byTask = new Map<string, typeof events>();
    for (const ev of events) {
      const list = byTask.get(ev.task_id) ?? [];
      list.push(ev);
      byTask.set(ev.task_id, list);
    }
    return { tasks: tasks.map((t) => ({ ...t, events: byTask.get(t.id) ?? [] })) };
  });

  // Worker 完成后的内部广播回调（只做 SSE 推送，业务落库在 Worker 事务内完成）
  app.post<{
    Body: {
      projectId?: string;
      taskId?: string;
      status?: TaskStatus;
      assetUri?: string;
      traceId?: string;
      error?: string;
    };
  }>("/internal/task-event", async (req, reply) => {
    const body = req.body ?? {};
    if (!body.projectId || !body.taskId || !body.status) {
      return reply.code(400).send({ error: "projectId, taskId, status required" });
    }
    publish(body.projectId, {
      type: "task.status",
      traceId: body.traceId ?? "",
      taskId: body.taskId,
      status: body.status,
      assetUri: body.assetUri,
    });
    return { ok: true };
  });

  // 文件卷读取：只允许 projectId/filename 两段，防路径穿越
  app.get<{ Params: { projectId: string; filename: string } }>(
    "/files/:projectId/:filename",
    async (req, reply) => {
      const { projectId, filename } = req.params;
      if (!/^[0-9a-f-]{36}$/i.test(projectId) || !/^[A-Za-z0-9._-]+$/.test(filename)) {
        return reply.code(400).send({ error: "invalid file path" });
      }
      const target = resolve(STORAGE_DIR, projectId, filename);
      if (!target.startsWith(resolve(STORAGE_DIR) + sep) || !existsSync(target)) {
        return reply.code(404).send({ error: "file not found" });
      }
      const dot = filename.lastIndexOf(".");
      const ext = dot >= 0 ? filename.slice(dot).toLowerCase() : "";
      return reply
        .header("Content-Type", CONTENT_TYPES[ext] ?? "application/octet-stream")
        .header("Content-Length", statSync(target).size)
        .send(createReadStream(target));
    }
  );
}
