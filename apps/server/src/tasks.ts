import type { HTTPMethods } from "fastify";

/** 任务与文件路由声明；实际 handler 统一在 handlers.ts（Fastify 与 Next Route Handlers 共用） */
export const TASK_ROUTES: Array<{ method: HTTPMethods; url: string }> = [
  { method: "POST", url: "/projects/:id/generate" },
  { method: "GET", url: "/projects/:id/tasks" },
  { method: "POST", url: "/internal/task-event" },
  { method: "GET", url: "/files/:projectId/:filename" },
];
