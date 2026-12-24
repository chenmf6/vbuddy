"use client";

import {
  applyEdgeChanges,
  applyNodeChanges,
  type Edge,
  type EdgeChange,
} from "@xyflow/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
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
    setTasks(taskRes.tasks);
    setTraces(traceRes);
  }, [projectId, mergeNodes]);

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
    const es = new EventSource(`${API_BASE}/projects/${projectId}/events`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const bind = <T extends ServerEvent["type"]>(
      type: T,
      handler: (event: Extract<ServerEvent, { type: T }>) => void
    ) => {
      es.addEventListener(type, (raw) => {
        try {
          handler(JSON.parse((raw as MessageEvent).data) as Extract<ServerEvent, { type: T }>);
        } catch (e) {
          console.error("SSE parse error", e);
        }
      });
    };

    bind("token", (ev) => setStreaming((s) => s + ev.text));
    bind("canvas.patch", (ev) => {
      if (ev.patch.nodes) mergeNodes(ev.patch.nodes);
      if (ev.patch.edges) setEdges(toFlowEdges(ev.patch.edges));
      setStreaming("");
      void reload().catch(console.error);
    });
    bind("task.status", (ev) => {
      if (ev.status === "succeeded" || ev.status === "failed") {
        void reload().catch(console.error);
      } else {
        api<{ tasks: TaskRecord[] }>(`/projects/${projectId}/tasks`)
          .then((r) => setTasks(r.tasks))
          .catch(console.error);
      }
    });
    bind("error", (ev) => {
      setStreaming("");
      setError(ev.message);
    });

    return () => es.close();
  }, [projectId, reload]);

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
      await api(`/sessions/${sessionId}/chat`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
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
      setTasks(r.tasks);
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
