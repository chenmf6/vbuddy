export type AssetKind =
  | "story"
  | "character"
  | "scene"
  | "storyboard"
  | "frame"
  | "video";

export type TaskType = "image" | "video";

export type TaskStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";

export interface Project {
  id: string;
  title: string;
  artStyle: string;
  canvasJson: CanvasDocument;
  createdAt: string;
  updatedAt: string;
}

export interface CanvasNodeData extends Record<string, unknown> {
  kind: AssetKind;
  label: string;
  prompt?: string;
  assetId?: string;
  version?: number;
  uri?: string;
}

export interface CanvasDocument {
  nodes: Array<{
    id: string;
    position: { x: number; y: number };
    data: CanvasNodeData;
  }>;
  edges: Array<{ id: string; source: string; target: string }>;
}

export interface Asset {
  id: string;
  projectId: string;
  kind: AssetKind;
  nodeId: string;
  version: number;
  uri: string | null;
  parentId: string | null;
  content: Record<string, unknown>;
  createdAt: string;
}

export interface GenerationTask {
  id: string;
  projectId: string;
  assetId: string | null;
  type: TaskType;
  status: TaskStatus;
  idempotencyKey: string;
  attempt: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
  error: string | null;
  runAfter: string;
}

export type ServerEvent =
  | { type: "token"; traceId: string; text: string }
  | { type: "tool_call"; traceId: string; name: string; args: unknown }
  | { type: "canvas.patch"; traceId: string; patch: Partial<CanvasDocument> }
  | {
      type: "task.status";
      traceId: string;
      taskId: string;
      status: TaskStatus;
      assetUri?: string;
    }
  | { type: "error"; traceId: string; message: string };
