import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type { ServerEvent } from "@vbuddy/shared";
import { DATABASE_URL, pool, query } from "../db.js";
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
}

let checkpointerPromise: Promise<PostgresSaver> | null = null;
export async function getCheckpointer(): Promise<PostgresSaver> {
  if (!checkpointerPromise) {
    checkpointerPromise = (async () => {
      const saver = PostgresSaver.fromConnString(DATABASE_URL);
      await saver.setup();
      return saver;
    })();
  }
  return checkpointerPromise;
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
      const plan = await planTurn(state.projectId, state.userText);
      await emitTokens(ctx, plan.preamble);
      return { tools: plan.tools, reply: plan.reply };
    })
    .addNode("tool_call", async (state) => {
      const results: ToolResult[] = [];
      for (const spec of state.tools) {
        const res = await executeTool(
          { projectId: state.projectId, traceId: ctx.traceId, emit: ctx.emit },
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

export async function runAgent(params: {
  projectId: string;
  sessionId: string;
  userText: string;
  traceId: string;
  emit: (event: ServerEvent) => void;
}): Promise<void> {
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
  const checkpointer = await getCheckpointer();
  const graph = buildAgent(ctx).compile({ checkpointer });

  // 持久化用户消息（含待调用工具占位）
  await query(
    `INSERT INTO messages (session_id, role, content, tool_calls, trace_id)
     VALUES ($1, 'user', $2, '[]'::jsonb, $3)`,
    [params.sessionId, params.userText, params.traceId]
  );

  let reply = "";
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
    ctx.emit({
      type: "error",
      traceId: params.traceId,
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  // 落库 assistant 消息 + tool_calls + trace_spans

  await query(
    `INSERT INTO messages (session_id, role, content, tool_calls, trace_id)
     VALUES ($1, 'assistant', $2, $3::jsonb, $4)`,
    [params.sessionId, reply, JSON.stringify(toolCalls), params.traceId]
  );
  await query(
    `INSERT INTO trace_spans (trace_id, name, input, output, latency_ms, status)
     VALUES ($1, 'agent.turn', $2::jsonb, $3::jsonb, $4, 'ok')`,
    [
      params.traceId,
      JSON.stringify({ userText: params.userText }),
      JSON.stringify({ tools: toolCalls.map((t) => t.name), reply }),
      Date.now() - started,
    ]
  );
}

export async function closePool(): Promise<void> {
  await pool.end();
}
