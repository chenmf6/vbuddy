import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { query } from "./db.js";
import { subscribe, publish } from "./events.js";
import { runAgent } from "./agent/graph.js";
import { registerTaskRoutes } from "./tasks.js";
import type { ProjectRow, AssetRow } from "./canvas.js";

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  await registerTaskRoutes(app);

  app.get("/health", async () => {
    await query("SELECT 1");
    return { status: "ok", db: "up" };
  });

  app.get("/projects", async () => query<ProjectRow>("SELECT * FROM projects ORDER BY updated_at DESC"));

  app.post<{ Body: { title?: string; artStyle?: string } }>(
    "/projects",
    async (req, reply) => {
      const title = String(req.body?.title ?? "未命名动画项目");
      const artStyle = String(req.body?.artStyle ?? "");
      const rows = await query<ProjectRow>(
        `INSERT INTO projects (title, art_style) VALUES ($1, $2) RETURNING *`,
        [title, artStyle]
      );
      const project = rows[0]!;
      const sessions = await query<{ id: string }>(
        `INSERT INTO sessions (project_id, title) VALUES ($1, '主对话') RETURNING id`,
        [project.id]
      );
      reply.code(201);
      return { project, sessionId: sessions[0]!.id };
    }
  );

  app.get<{ Params: { id: string } }>("/projects/:id", async (req, reply) => {
    const rows = await query<ProjectRow>("SELECT * FROM projects WHERE id = $1", [req.params.id]);
    if (!rows[0]) return reply.code(404).send({ error: "project not found" });
    const [sessions, assets] = await Promise.all([
      query("SELECT * FROM sessions WHERE project_id = $1 ORDER BY created_at", [req.params.id]),
      query<AssetRow>("SELECT * FROM assets WHERE project_id = $1 ORDER BY created_at", [req.params.id]),
    ]);
    return { project: rows[0], sessions, assets };
  });

  app.patch<{ Params: { id: string }; Body: { title?: string; artStyle?: string } }>(
    "/projects/:id",
    async (req, reply) => {
      const rows = await query<ProjectRow>(
        `UPDATE projects SET title = COALESCE($2, title), art_style = COALESCE($3, art_style), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [req.params.id, req.body?.title ?? null, req.body?.artStyle ?? null]
      );
      if (!rows[0]) return reply.code(404).send({ error: "project not found" });
      return rows[0];
    }
  );

  app.post<{ Params: { id: string }; Body: { title?: string } }>(
    "/projects/:id/sessions",
    async (req, reply) => {
      const rows = await query(
        `INSERT INTO sessions (project_id, title) VALUES ($1, $2) RETURNING *`,
        [req.params.id, String(req.body?.title ?? "新会话")]
      );
      reply.code(201);
      return rows[0];
    }
  );

  app.get<{ Params: { id: string } }>("/sessions/:id/messages", async (req) =>
    query("SELECT * FROM messages WHERE session_id = $1 ORDER BY created_at", [req.params.id])
  );

  app.get<{ Params: { id: string } }>("/projects/:id/assets", async (req) =>
    query<AssetRow>("SELECT * FROM assets WHERE project_id = $1 ORDER BY created_at", [req.params.id])
  );

  app.get<{ Params: { id: string } }>("/projects/:id/traces", async (req) =>
    query(
      `SELECT t.* FROM trace_spans t
       WHERE t.trace_id IN (
         SELECT DISTINCT m.trace_id FROM messages m
         JOIN sessions s ON s.id = m.session_id
         WHERE s.project_id = $1
       )
       ORDER BY t.created_at DESC LIMIT 100`,
      [req.params.id]
    )
  );

  // SSE：连接后由 POST /sessions/:id/chat 触发事件广播
  app.get<{ Params: { id: string } }>("/projects/:id/events", async (req, reply) => {
    const raw = reply.raw;
    subscribe(req.params.id, raw, req.headers.origin);
    // 交给 Node 原生响应，Fastify 不再自动结束
    return await new Promise<never>(() => {});
  });

  app.post<{ Params: { id: string }; Body: { text?: string } }>(
    "/sessions/:id/chat",
    async (req, reply) => {
      const text = String(req.body?.text ?? "").trim();
      if (!text) return reply.code(400).send({ error: "text required" });

      const sess = await query<{ id: string; project_id: string }>(
        "SELECT id, project_id FROM sessions WHERE id = $1",
        [req.params.id]
      );
      const session = sess[0];
      if (!session) return reply.code(404).send({ error: "session not found" });

      const traceId = randomUUID();
      // 后台执行，事件经 SSE Hub 推送；立即返回 traceId 供前端关联
      void runAgent({
        projectId: session.project_id,
        sessionId: session.id,
        userText: text,
        traceId,
        emit: (event) => publish(session.project_id, event),
      }).catch((err) => {
        publish(session.project_id, {
          type: "error",
          traceId,
          message: err instanceof Error ? err.message : String(err),
        });
      });

      return { traceId, accepted: true };
    }
  );
}
