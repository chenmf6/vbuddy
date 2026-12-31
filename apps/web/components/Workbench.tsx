"use client";

import {
  applyEdgeChanges,
  applyNodeChanges,
  type Edge,
  type EdgeChange,
} from "@xyflow/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerEvent, TaskType } from "@vbuddy/shared";
import {
  API_BASE,
  api,
  type AssetRecord,
  type MessageRecord,
  type ProjectDetail,
  type ProjectRecord,
  type TaskRecord,
  type TraceSpanRecord,
} from "@/lib/api";
import AssetRail from "./AssetRail";
import TracePanel from "./TracePanel";
import CanvasBoard, {
  toFlowEdges,
  toFlowNodes,
  type CreativeFlowNode,
} from "./CanvasBoard";
import ChatPanel from "./ChatPanel";

export default function Workbench({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [assets, setAssets] = useState<AssetRecord[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [traces, setTraces] = useState<TraceSpanRecord[]>([]);
  const [nodes, setNodes] = useState<CreativeFlowNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [streaming, setStreaming] = useState("");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");

  /** 合并画布节点：保留 React Flow 已测量的尺寸，避免 reload/SSE 覆盖导致节点隐藏与连线丢失 */
  const mergeNodes = useCallback(
    (rawNodes: Parameters<typeof toFlowNodes>[0]) =>
      setNodes((prev) => {
        const measured = new Map(prev.map((n) => [n.id, n.measured]));
        return toFlowNodes(rawNodes).map((n) => ({
          ...n,
          measured: measured.get(n.id),
        }));
      }),
    []
  );

  const taskStatusRef = useRef<Map<string, TaskRecord["status"]>>(new Map());

  /** 更新任务列表；返回是否有任务新进入终态（需刷新画布与资产） */
  const syncTasks = useCallback((next: TaskRecord[]) => {
    let newlyTerminal = false;
    for (const t of next) {
      const prev = taskStatusRef.current.get(t.id);
      if (prev && prev !== t.status && (t.status === "succeeded" || t.status === "failed")) {
        newlyTerminal = true;
      }
      taskStatusRef.current.set(t.id, t.status);
    }
    setTasks(next);
    return newlyTerminal;
  }, []);

  const reload = useCallback(async () => {
    const detail = await api<ProjectDetail>(`/projects/${projectId}`);
    setProject(detail.project);
    setAssets(detail.assets);
    const sid = detail.sessions[0]?.id ?? "";
    setSessionId(sid);
    mergeNodes(detail.project.canvas_json?.nodes ?? []);
    setEdges(toFlowEdges(detail.project.canvas_json?.edges ?? []));
    const [msgs, taskRes, traceRes] = await Promise.all([
      sid
        ? api<MessageRecord[]>(`/sessions/${sid}/messages`)
        : Promise.resolve([] as MessageRecord[]),
      api<{ tasks: TaskRecord[] }>(`/projects/${projectId}/tasks`),
      api<TraceSpanRecord[]>(`/projects/${projectId}/traces`),
    ]);
    setMessages(msgs);
    syncTasks(taskRes.tasks);
    setTraces(traceRes);
  }, [projectId, mergeNodes, syncTasks]);

  const handleServerEvent = useCallback(
    (ev: ServerEvent) => {
      switch (ev.type) {
        case "token":
          setStreaming((s) => s + ev.text);
          break;
        case "canvas.patch":
          if (ev.patch.nodes) mergeNodes(ev.patch.nodes);
          if (ev.patch.edges) setEdges(toFlowEdges(ev.patch.edges));
          setStreaming("");
          void reload().catch(console.error);
          break;
        case "task.status":
          if (ev.status === "succeeded" || ev.status === "failed") {
            void reload().catch(console.error);
          } else {
            api<{ tasks: TaskRecord[] }>(`/projects/${projectId}/tasks`)
              .then((r) => syncTasks(r.tasks))
              .catch(console.error);
          }
          break;
        case "error":
          setStreaming("");
          setError(ev.message);
          break;
        case "tool_call":
          break;
      }
    },
    [projectId, reload, mergeNodes, syncTasks]
  );

  // 云端常驻容器回调 /internal/task-event 命中随机 isolate，无法送达另一 isolate 的 /events 长连接；
  // 有活动任务时轮询 tasks 兜底，终态变化时 reload 画布与资产（本地 SSE 仍即时生效）
  const hasActiveTasks = tasks.some(
    (t) => t.status === "pending" || t.status === "running"
  );
  useEffect(() => {
    if (!hasActiveTasks) return;
    const timer = setInterval(() => {
      api<{ tasks: TaskRecord[] }>(`/projects/${projectId}/tasks`)
        .then((r) => {
          if (syncTasks(r.tasks)) void reload().catch(console.error);
        })
        .catch(console.error);
    }, 1500);
    return () => clearInterval(timer);
  }, [hasActiveTasks, projectId, reload, syncTasks]);

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
    // 跨请求通道：承载常驻容器回调 / /generate 的 task.status；chat 事件走 POST 请求内 SSE
    const es = new EventSource(`${API_BASE}/projects/${projectId}/events`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    const types: ServerEvent["type"][] = ["token", "canvas.patch", "task.status", "error"];
    for (const type of types) {
      es.addEventListener(type, (raw) => {
        try {
          handleServerEvent(JSON.parse((raw as MessageEvent).data) as ServerEvent);
        } catch (e) {
          console.error("SSE parse error", e);
        }
      });
    }
    return () => es.close();
  }, [projectId, reload, handleServerEvent]);

  async function handleSend(text: string) {
    if (!sessionId) return;
    setError("");
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${Date.now()}`,
        session_id: sessionId,
        role: "user",
        content: text,
        tool_calls: [],
        created_at: new Date().toISOString(),
      },
    ]);
    setStreaming("");
    try {
      const res = await fetch(`${API_BASE}/sessions/${sessionId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(`请求失败 (${res.status})`);
      if (!res.body) throw new Error("响应无流式内容");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const push = (chunk: string) => {
        buf += chunk;
        let idx: number;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (!frame.trim() || frame.startsWith(":")) continue;
          let type = "";
          const data: string[] = [];
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) type = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
          }
          if (!type || data.length === 0) continue;
          try {
            handleServerEvent(JSON.parse(data.join("\n")) as ServerEvent);
          } catch (e) {
            console.error("SSE parse error", e);
          }
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        push(decoder.decode(value, { stream: true }));
      }
      push(decoder.decode());
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleGenerate(nodeId: string, type: TaskType) {
    setError("");
    try {
      await api(`/projects/${projectId}/generate`, {
        method: "POST",
        body: JSON.stringify({ nodeId, type }),
      });
      const r = await api<{ tasks: TaskRecord[] }>(`/projects/${projectId}/tasks`);
      syncTasks(r.tasks);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div>
      <header className="topbar">
        <Link href="/" className="brand" style={{ textDecoration: "none", color: "inherit" }}>
          V<span>Buddy</span>
        </Link>
        <span className="badge">{project?.title ?? "加载中…"}</span>
        <span className={`badge ${connected ? "" : "offline"}`}>
          {connected ? "SSE 已连接" : "SSE 未连接"}
        </span>
        {error && <span style={{ color: "#b91c1c", fontSize: 12 }}>{error}</span>}
        <span style={{ marginLeft: "auto" }}>
          <TracePanel traces={traces} onRefresh={() => void reload().catch(console.error)} />
        </span>
      </header>
      <div className="workbench">
        <aside className="rail">
          <div className="panel-head">资产树 <span className="badge">{assets.length}</span></div>
          <AssetRail assets={assets} />
        </aside>
        <section className="canvas-area">
          <CanvasBoard
            nodes={nodes}
            edges={edges}
            onNodesChange={(changes) =>
              setNodes((ns) => applyNodeChanges(changes, ns) as CreativeFlowNode[])
            }
            onEdgesChange={(changes) => setEdges((es) => applyEdgeChanges(changes, es))}
            onGenerate={handleGenerate}
          />
        </section>
        <aside className="chat">
          <div className="panel-head">Agent 与任务</div>
          <ChatPanel messages={messages} streaming={streaming} tasks={tasks} onSend={handleSend} />
        </aside>
      </div>
    </div>
  );
}
