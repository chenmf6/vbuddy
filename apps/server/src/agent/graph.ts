import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import type { ServerEvent } from "@vbuddy/shared";
import { cfHyperdriveUrl, DATABASE_URL, pool, query } from "../db.js";
import { planTurn } from "./planner.js";
import { executeTool, type ToolCallSpec, type ToolResult } from "./tools.js";

const State = Annotation.Root({
  projectId: Annotation<string>,
  sessionId: Annotation<string>,
  traceId: Annotation<string>,
  userText: Annotation<string>,
  tools: Annotation<ToolCallSpec[]>,
  results: Annotation<ToolResult[]>,
  reply: Annotation<string>,
});

export interface RunContext {
  emit: (event: ServerEvent) => void;
  traceId: string;
  parentSpanId?: string;
}

export interface CheckpointerHandle {
  saver: PostgresSaver;
  /** 释放本次请求专属的 pg.Pool；本地共享 pool 时为空操作 */
  close: () => Promise<void>;
}

let localCheckpointerPromise: Promise<PostgresSaver> | null = null;

/**
 * 按请求获取 PostgresSaver：
 * - Cloudflare Workers（命中 Hyperdrive）：每请求新建 pg.Pool + PostgresSaver，
 *   由调用方在请求结束时 await close()；Workers 禁止跨请求持有 I/O，故不可复用模块级 pool。
 * - 本地 / 常驻容器：复用模块级单例与共享 pool，close() 为空操作。
 */
export async function getCheckpointer(): Promise<CheckpointerHandle> {
  const hurl = cfHyperdriveUrl();
  if (hurl) {
    const reqPool = new pg.Pool({ connectionString: hurl });
    try {
      const saver = new PostgresSaver(reqPool);
      await saver.setup();
      return { saver, close: () => reqPool.end() };
    } catch (err) {
      await reqPool.end();
      throw err;
    }
  }
  if (!localCheckpointerPromise) {
    localCheckpointerPromise = (async () => {
      const saver = PostgresSaver.fromConnString(DATABASE_URL);
      await saver.setup();
      return saver;
    })();
  }
  return { saver: await localCheckpointerPromise, close: async () => {} };
}

async function emitTokens(
  ctx: RunContext,
  text: string,
  kind: "token" | "reply_token" = "token"
): Promise<void> {
  if (!text) return;
  const size = 8;
  for (let i = 0; i < text.length; i += size) {
    const chunk = text.slice(i, i + size);
    if (kind === "token") {
      ctx.emit({ type: "token", traceId: ctx.traceId, text: chunk });
    }
    await new Promise((r) => setTimeout(r, 12));
  }
}

export function buildAgent(ctx: RunContext) {
  const workflow = new StateGraph(State)
    .addNode("plan", async (state) => {
      const started = Date.now();
      const plan = await planTurn(state.projectId, state.userText);
      await emitTokens(ctx, plan.preamble);
      await query(
        `INSERT INTO trace_spans (trace_id, parent_id, name, input, output, latency_ms, status)
         VALUES ($1, $2, 'agent.plan', $3::jsonb, $4::jsonb, $5, 'ok')`,
        [ctx.traceId, ctx.parentSpanId ?? null, JSON.stringify({ userText: state.userText }), JSON.stringify({ tools: plan.tools.map((t) => t.name) }), Date.now() - started]
      );
      return { tools: plan.tools, reply: plan.reply };
    })
    .addNode("tool_call", async (state) => {
      const results: ToolResult[] = [];
      for (const spec of state.tools) {
        const res = await executeTool(
          { projectId: state.projectId, traceId: ctx.traceId, parentSpanId: ctx.parentSpanId, emit: ctx.emit },
          spec
        );
        results.push(res);
      }
      return { results };
    })
    .addNode("summarize", async (state) => {
      // 轻量上下文压缩：最近 3 条用户消息拼成会话摘要
      const rows = await query<{ content: string }>(
        `SELECT content FROM messages
         WHERE session_id = $1 AND role = 'user'
         ORDER BY created_at DESC LIMIT 3`,
        [state.sessionId]
      );
      const summary = rows
        .map((r) => r.content)
        .reverse()
        .join(" | ")
        .slice(0, 1000);
      await query(
        "UPDATE sessions SET context_summary = $2 WHERE id = $1",
        [state.sessionId, summary]
      );
      return {};
    })
    .addNode("respond", async (state) => {
      await emitTokens(ctx, state.reply);
      return {};
    })
    .addEdge(START, "plan")
    .addEdge("plan", "tool_call")
    .addEdge("tool_call", "summarize")
    .addEdge("summarize", "respond")
    .addEdge("respond", END);

  return workflow;
}

export interface RunAgentParams {
  projectId: string;
  sessionId: string;
  userText: string;
  traceId: string;
  emit: (event: ServerEvent) => void;
}

async function runAgentWithCheckpointer(
  params: RunAgentParams,
  checkpointer: PostgresSaver
): Promise<void> {
  const started = Date.now();
  const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ctx: RunContext = {
    traceId: params.traceId,
    emit: (event) => {
      if (event.type === "tool_call") {
        toolCalls.push({ name: event.name, args: event.args as Record<string, unknown> });
      }
      params.emit(event);
    },
  };
  const graph = buildAgent(ctx).compile({ checkpointer });

  // 持久化用户消息（含待调用工具占位）
  await query(
    `INSERT INTO messages (session_id, role, content, tool_calls, trace_id)
     VALUES ($1, 'user', $2, '[]'::jsonb, $3)`,
    [params.sessionId, params.userText, params.traceId]
  );

  // 先落 root span，子 span 通过 parent_id 挂到同一 trace_id 下
  const rootSpan = await query<{ id: string }>(
    `INSERT INTO trace_spans (trace_id, name, input, status)
     VALUES ($1, 'agent.turn', $2::jsonb, 'running') RETURNING id`,
    [params.traceId, JSON.stringify({ userText: params.userText })]
  );
  ctx.parentSpanId = rootSpan[0]?.id;

  let reply = "";
  let spanStatus = "ok";
  try {
    const finalState = await graph.invoke(
      {
        projectId: params.projectId,
        sessionId: params.sessionId,
        traceId: params.traceId,
        userText: params.userText,
        tools: [],
        results: [],
        reply: "",
      },
      { configurable: { thread_id: params.sessionId } }
    );
    reply = String(finalState.reply ?? "");
  } catch (err) {
    spanStatus = "error";
    ctx.emit({
      type: "error",
      traceId: params.traceId,
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    // 无论成功失败都补齐 root span 耗时与状态，保证链路可追踪
    await query(
      `UPDATE trace_spans
       SET output = $2::jsonb, latency_ms = $3, status = $4
       WHERE trace_id = $1 AND name = 'agent.turn' AND parent_id IS NULL`,
      [params.traceId, JSON.stringify({ tools: toolCalls.map((t) => t.name), reply }), Date.now() - started, spanStatus]
    );
  }

  // 落库 assistant 消息 + tool_calls
  await query(
    `INSERT INTO messages (session_id, role, content, tool_calls, trace_id)
     VALUES ($1, 'assistant', $2, $3::jsonb, $4)`,
    [params.sessionId, reply, JSON.stringify(toolCalls), params.traceId]
  );
}

/** 请求级入口：获取专属 checkpointer，执行完成后按请求释放 pg.Pool */
export async function runAgent(params: RunAgentParams): Promise<void> {
  const { saver, close } = await getCheckpointer();
  try {
    await runAgentWithCheckpointer(params, saver);
  } finally {
    await close();
  }
}

export async function closePool(): Promise<void> {
  await pool.end();
}
