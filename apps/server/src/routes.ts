import type { FastifyInstance, HTTPMethods } from "fastify";
import { handleApi } from "./handlers.js";
import { subscribeNode } from "./events.js";
import { TASK_ROUTES } from "./tasks.js";

const ROUTES: Array<{ method: HTTPMethods; url: string }> = [
  { method: "GET", url: "/health" },
  { method: "GET", url: "/projects" },
  { method: "POST", url: "/projects" },
  { method: "GET", url: "/projects/:id" },
  { method: "PATCH", url: "/projects/:id" },
  { method: "POST", url: "/projects/:id/sessions" },
  { method: "GET", url: "/sessions/:id/messages" },
  { method: "GET", url: "/projects/:id/assets" },
  { method: "GET", url: "/projects/:id/traces" },
  { method: "GET", url: "/projects/:id/events" },
  { method: "POST", url: "/sessions/:id/chat" },
  ...TASK_ROUTES,
];

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  for (const { method, url } of ROUTES) {
    app.route({
      method,
      url,
      handler: async (req, reply) => {
        if (url === "/projects/:id/events") {
          subscribeNode((req.params as { id: string }).id, reply.raw, req.headers.origin);
          // 交给 Node 原生响应，Fastify 不再自动结束
          return await new Promise<never>(() => {});
        }
        const result = await handleApi(req.method, req.url, req.body);
        if (result.stream) {
          reply.hijack();
          reply.raw.writeHead(result.status, result.headers ?? {});
          const reader = result.stream.getReader();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!reply.raw.writableEnded) reply.raw.write(value);
            }
          } finally {
            reader.releaseLock();
            if (!reply.raw.writableEnded) reply.raw.end();
          }
          return;
        }
        return reply
          .code(result.status)
          .headers(result.headers ?? {})
          .send(result.body);
      },
    });
  }
}
