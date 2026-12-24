import type { ServerResponse } from "node:http";
import type { ServerEvent } from "@vbuddy/shared";

type Subscriber = { res: ServerResponse; lastEventId?: string };

const subscribers = new Map<string, Set<Subscriber>>();

export function subscribe(
  projectId: string,
  res: ServerResponse,
  origin?: string
): () => void {
  // SSE 走 reply.raw，绕过了 @fastify/cors，需手动补齐 CORS 头
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
  });
  res.write(": connected\n\n");

  const sub: Subscriber = { res };
  let set = subscribers.get(projectId);
  if (!set) {
    set = new Set();
    subscribers.set(projectId, set);
  }
  set.add(sub);

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 20_000);

  const cleanup = () => {
    clearInterval(heartbeat);
    set?.delete(sub);
    if (set && set.size === 0) subscribers.delete(projectId);
  };
  res.on("close", cleanup);
  return cleanup;
}

export function publish(projectId: string, event: ServerEvent): void {
  const set = subscribers.get(projectId);
  if (!set) return;
  const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const sub of set) {
    if (!sub.res.writableEnded) sub.res.write(payload);
  }
}

export function subscriberCount(projectId: string): number {
  return subscribers.get(projectId)?.size ?? 0;
}
