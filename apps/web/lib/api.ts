export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE || "http://localhost:4000";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export interface ProjectRecord {
  id: string;
  title: string;
  art_style: string;
  canvas_json: { nodes: CanvasNodeRecord[]; edges: CanvasEdgeRecord[] };
  created_at: string;
  updated_at: string;
}

export interface CanvasNodeRecord {
  id: string;
  position: { x: number; y: number };
  data: {
    kind: string;
    label: string;
    prompt?: string;
    assetId?: string;
    version?: number;
    uri?: string;
  };
}

export interface CanvasEdgeRecord {
  id: string;
  source: string;
  target: string;
}

export interface AssetRecord {
  id: string;
  project_id: string;
  kind: string;
  node_id: string;
  version: number;
  uri: string | null;
  content: Record<string, unknown>;
  created_at: string;
}

export interface MessageRecord {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_calls: Array<{ name: string; args: Record<string, unknown> }>;
  created_at: string;
}

export interface TaskEventRecord {
  id: string;
  task_id: string;
  event: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  type: "image" | "video";
  status: "pending" | "running" | "succeeded" | "failed" | "canceled";
  attempt: number;
  max_attempts: number;
  error: string | null;
  payload: { nodeId?: string; targetNodeId?: string; label?: string };
  created_at: string;
  events: TaskEventRecord[];
}

export interface TraceSpanRecord {
  id: string;
  trace_id: string;
  parent_id: string | null;
  name: string;
  input: Record<string, unknown> | null;
  output: Record<string, unknown> | null;
  latency_ms: number | null;
  status: string;
  created_at: string;
}

export interface ProjectDetail {
  project: ProjectRecord;
  sessions: Array<{ id: string; project_id: string; title: string }>;
  assets: AssetRecord[];
}
