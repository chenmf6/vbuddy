import type { CanvasDocument, TaskStatus, TaskType } from "@vbuddy/shared";
import {
  STORAGE_BACKEND,
  SUPABASE_STORAGE_BUCKET,
  SUPABASE_URL,
  query,
  withTransaction,
} from "./db.js";
import { formatSseEvent, publish, SSE_HEADERS } from "./events.js";
import { runAgent, type RunAgentParams } from "./agent/graph.js";
import type { AssetRow, ProjectRow } from "./canvas.js";

export interface ApiResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** 请求内 SSE 流；存在时传输层直接输出该流而非序列化 body */
  stream?: ReadableStream<Uint8Array>;
}

/** 请求内流式执行 Agent：emit 直推该 SSE 流，响应返回与 Agent 生命周期绑定 */
function createChatStream(
  params: Omit<RunAgentParams, "emit">
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cancelled = false;
  let emittedError = false;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (cancelled) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cancelled = true;
        }
      };
      send(": connected\n\n");
      try {
        await runAgent({
          ...params,
          emit: (event) => {
            if (event.type === "error") emittedError = true;
            send(formatSseEvent(event));
          },
        });
      } catch (e) {
        if (!emittedError) {
          send(
            formatSseEvent({
              type: "error",
              traceId: params.traceId,
              message: e instanceof Error ? e.message : String(e),
            })
          );
        }
      } finally {
        if (!cancelled) {
          try {
            controller.close();
          } catch {
            // 客户端已断开
          }
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });
}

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

const uuidRe = /^[0-9a-f-]{36}$/i;
const uuid = () => globalThis.crypto.randomUUID();
const ok = (body: unknown, status = 200): ApiResult => ({ status, body });
const err = (status: number, error: string): ApiResult => ({ status, body: { error } });
const redirect = (location: string): ApiResult => ({
  status: 302,
  body: null,
  headers: { Location: location },
});
const fileResult = (data: Uint8Array, contentType: string): ApiResult => ({
  status: 200,
  body: data,
  headers: { "Content-Type": contentType },
});

function parseBody(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      return parseBody(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  return {};
}

function str(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

/** 与传输层无关的 REST 内核：Fastify 与 Next Route Handlers 共用同一套 SQL/事务逻辑 */
export async function handleApi(
  method: string,
  rawPath: string,
  rawBody?: unknown
): Promise<ApiResult> {
  const path = "/" + rawPath.split("?")[0]!.replace(/^\/+/, "").replace(/^\/api\//, "");
  const m = method.toUpperCase();
  const body = parseBody(rawBody);

  // GET /health
  if (m === "GET" && path === "/health") {
    await query("SELECT 1");
    return ok({ status: "ok", db: "up" });
  }

  // GET|POST /projects
  if (path === "/projects") {
    if (m === "GET") {
      return ok(await query<ProjectRow>("SELECT * FROM projects ORDER BY updated_at DESC"));
    }
    if (m === "POST") {
      const title = str(body.title) || "未命名动画项目";
      const artStyle = str(body.artStyle);
      const rows = await query<ProjectRow>(
        `INSERT INTO projects (title, art_style) VALUES ($1, $2) RETURNING *`,
        [title, artStyle]
      );
      const project = rows[0]!;
      const sessions = await query<{ id: string }>(
        `INSERT INTO sessions (project_id, title) VALUES ($1, '主对话') RETURNING id`,
        [project.id]
      );
      return ok({ project, sessionId: sessions[0]!.id }, 201);
    }
  }

  // /projects/:id
  let match = path.match(/^\/projects\/([0-9a-f-]{36})$/i);
  if (match) {
    const id = match[1]!;
    if (m === "GET") {
      const rows = await query<ProjectRow>("SELECT * FROM projects WHERE id = $1", [id]);
      if (!rows[0]) return err(404, "project not found");
      const [sessions, assets] = await Promise.all([
        query("SELECT * FROM sessions WHERE project_id = $1 ORDER BY created_at", [id]),
        query<AssetRow>("SELECT * FROM assets WHERE project_id = $1 ORDER BY created_at", [id]),
      ]);
      return ok({ project: rows[0], sessions, assets });
    }
    if (m === "PATCH") {
      const rows = await query<ProjectRow>(
        `UPDATE projects SET title = COALESCE($2, title), art_style = COALESCE($3, art_style), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, body.title === undefined ? null : str(body.title), body.artStyle === undefined ? null : str(body.artStyle)]
      );
      if (!rows[0]) return err(404, "project not found");
      return ok(rows[0]);
    }
  }

  // POST /projects/:id/sessions
  match = path.match(/^\/projects\/([0-9a-f-]{36})\/sessions$/i);
  if (match && m === "POST") {
    const rows = await query(
      `INSERT INTO sessions (project_id, title) VALUES ($1, $2) RETURNING *`,
      [match[1]!, str(body.title) || "新会话"]
    );
    return ok(rows[0], 201);
  }

  // GET /sessions/:id/messages
  match = path.match(/^\/sessions\/([0-9a-f-]{36})\/messages$/i);
  if (match && m === "GET") {
    return ok(
      await query("SELECT * FROM messages WHERE session_id = $1 ORDER BY created_at", [match[1]!])
    );
  }

  // GET /projects/:id/assets
  match = path.match(/^\/projects\/([0-9a-f-]{36})\/assets$/i);
  if (match && m === "GET") {
    return ok(
      await query<AssetRow>("SELECT * FROM assets WHERE project_id = $1 ORDER BY created_at", [match[1]!])
    );
  }

  // GET /projects/:id/traces
  match = path.match(/^\/projects\/([0-9a-f-]{36})\/traces$/i);
  if (match && m === "GET") {
    return ok(
      await query(
        `SELECT t.* FROM trace_spans t
         WHERE t.trace_id IN (
           SELECT DISTINCT m.trace_id FROM messages m
           JOIN sessions s ON s.id = m.session_id
           WHERE s.project_id = $1
         )
         ORDER BY t.created_at DESC LIMIT 100`,
        [match[1]!]
      )
    );
  }

  // POST /sessions/:id/chat
  match = path.match(/^\/sessions\/([0-9a-f-]{36})\/chat$/i);
  if (match && m === "POST") {
    const text = str(body.text).trim();
    if (!text) return err(400, "text required");
    const sess = await query<{ id: string; project_id: string }>(
      "SELECT id, project_id FROM sessions WHERE id = $1",
      [match[1]!]
    );
    const session = sess[0];
    if (!session) return err(404, "session not found");

    const traceId = uuid();
    return {
      status: 200,
      body: null,
      headers: SSE_HEADERS,
      stream: createChatStream({
        projectId: session.project_id,
        sessionId: session.id,
        userText: text,
        traceId,
      }),
    };
  }

  // POST /projects/:id/generate（事务内幂等入队）
  match = path.match(/^\/projects\/([0-9a-f-]{36})\/generate$/i);
  if (match && m === "POST") {
    const projectId = match[1]!;
    const nodeId = str(body.nodeId).trim();
    const type = body.type;
    if (!nodeId || (type !== "image" && type !== "video")) {
      return err(400, "nodeId and type(image|video) required");
    }

    const traceId = uuid();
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
        str(body.targetNodeId).trim() || `${nodeId}-${type === "image" ? "frame" : "video"}`;
      const idempotencyKey =
        str(body.idempotencyKey).trim() || `${nodeId}:${type}:v${version}`;
      const payload = {
        nodeId,
        targetNodeId,
        type,
        prompt: str(body.prompt) || str(node.data.prompt) || str(node.data.label),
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

    if (result === null) return err(404, "project not found");
    if (result === undefined) return err(404, "node not found");
    if (result.task) {
      publish(projectId, {
        type: "task.status",
        traceId,
        taskId: result.task.id,
        status: "pending",
      });
    }
    return ok({ task: result.task, deduplicated: result.deduplicated, traceId });
  }

  // GET /projects/:id/tasks
  match = path.match(/^\/projects\/([0-9a-f-]{36})\/tasks$/i);
  if (match && m === "GET") {
    const tasks = await query<TaskRow>(
      "SELECT * FROM generation_tasks WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50",
      [match[1]!]
    );
    if (tasks.length === 0) return ok({ tasks: [] });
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
    return ok({ tasks: tasks.map((t) => ({ ...t, events: byTask.get(t.id) ?? [] })) });
  }

  // POST /internal/task-event
  if (m === "POST" && path === "/internal/task-event") {
    if (!body.projectId || !body.taskId || !body.status) {
      return err(400, "projectId, taskId, status required");
    }
    publish(str(body.projectId), {
      type: "task.status",
      traceId: str(body.traceId),
      taskId: str(body.taskId),
      status: body.status as TaskStatus,
      assetUri: body.assetUri === undefined ? undefined : str(body.assetUri),
    });
    return ok({ ok: true });
  }

  // GET /files/:projectId/:filename
  match = path.match(/^\/files\/([^/]+)\/([^/]+)$/);
  if (match && m === "GET") {
    const [, projectId, filename] = match;
    if (!uuidRe.test(projectId!) || !/^[A-Za-z0-9._-]+$/.test(filename!)) {
      return err(400, "invalid file path");
    }
    if (STORAGE_BACKEND === "supabase" && SUPABASE_URL) {
      return redirect(
        `${SUPABASE_URL.replace(/\/$/, "")}/storage/v1/object/public/${SUPABASE_STORAGE_BUCKET}/${projectId}/${filename}`
      );
    }
    // 本地文件卷按需动态加载，不进入 Workers 执行路径
    const { readFile } = await import("node:fs/promises");
    const { resolve, sep } = await import("node:path");
    const root = resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || resolve(process.cwd(), "storage/assets"));
    const target = resolve(/*turbopackIgnore: true*/ root, projectId!, filename!);
    if (!target.startsWith(root + sep)) return err(404, "file not found");
    let data: Buffer;
    try {
      data = await readFile(target);
    } catch {
      return err(404, "file not found");
    }
    const dot = filename!.lastIndexOf(".");
    const ext = dot >= 0 ? filename!.slice(dot).toLowerCase() : "";
    return fileResult(new Uint8Array(data), CONTENT_TYPES[ext] ?? "application/octet-stream");
  }

  return err(404, "not found");
}
