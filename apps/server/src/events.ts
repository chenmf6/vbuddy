import type { ServerResponse } from "node:http";
import type { ServerEvent } from "@vbuddy/shared";

export interface SseSink {
  write(chunk: string): void;
  onClose(cb: () => void): void;
}

export const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** 传输无关的 SSE 帧序列化，请求内流式与订阅广播共用 */
export function formatSseEvent(event: ServerEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

type Subscriber = { sink: SseSink };
const subscribers = new Map<string, Set<Subscriber>>();

/** 传输无关的 SSE 广播内核：Node（Fastify）与 Web（Next Route Handler）共用 */
export function connectSse(projectId: string, sink: SseSink): () => void {
  sink.write(": connected\n\n");
  const sub: Subscriber = { sink };
  let set = subscribers.get(projectId);
  if (!set) {
    set = new Set();
    subscribers.set(projectId, set);
  }
  set.add(sub);

  const heartbeatMs = Number(process.env.SSE_HEARTBEAT_MS ?? 20_000);
  const heartbeat = heartbeatMs > 0
    ? setInterval(() => sink.write(": ping\n\n"), heartbeatMs)
    : null;

  const cleanup = () => {
    if (heartbeat) clearInterval(heartbeat);
    set?.delete(sub);
    if (set && set.size === 0) subscribers.delete(projectId);
  };
  sink.onClose(cleanup);
  return cleanup;
}

export function publish(projectId: string, event: ServerEvent): void {
  const set = subscribers.get(projectId);
  if (!set) return;
  const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const sub of set) {
    try {
      sub.sink.write(payload);
    } catch {
      // 单个断开的订阅者不影响其他连接
    }
  }
}

export function subscriberCount(projectId: string): number {
  return subscribers.get(projectId)?.size ?? 0;
}

/** Node / Fastify 适配：SSE 走 reply.raw，需手动补齐 CORS 头 */
export function subscribeNode(
  projectId: string,
  res: ServerResponse,
  origin?: string
): () => void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
  });
  return connectSse(projectId, {
    write: (chunk) => {
      if (!res.writableEnded) res.write(chunk);
    },
    onClose: (cb) => res.on("close", cb),
  });
}

/** Web / Next Route Handler 适配：返回标准 text/event-stream ReadableStream */
export function subscribeWeb(projectId: string): {
  stream: ReadableStream<Uint8Array>;
  close: () => void;
} {
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const sink: SseSink = {
        write: (chunk) => {
          if (cancelled) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup?.();
          }
        },
        // connectSse 传入的 cb 就是它自己的 cleanup 函数
        onClose: (cb) => {
          cleanup = cb;
        },
      };
      connectSse(projectId, sink);
    },
    cancel() {
      cancelled = true;
      cleanup?.();
    },
  });
  return { stream, close: () => cleanup?.() };
}

// 兼容旧调用名
export const subscribe = subscribeNode;
