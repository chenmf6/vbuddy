"use client";

import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  applyEdgeChanges,
  applyNodeChanges,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import { createContext, useContext, useMemo } from "react";
import type { TaskType } from "@vbuddy/shared";

export interface CreativeNodeData extends Record<string, unknown> {
  kind: string;
  label: string;
  prompt?: string;
  assetId?: string;
  version?: number;
  uri?: string;
}

export type CreativeFlowNode = Node<CreativeNodeData, "creative">;

const ACTIONS = createContext<(nodeId: string, type: TaskType) => void>(() => {});

const KIND_META: Record<string, { title: string; color: string }> = {
  story: { title: "故事", color: "#4f6bff" },
  character: { title: "角色", color: "#9b6bff" },
  scene: { title: "场景", color: "#16a394" },
  storyboard: { title: "分镜", color: "#f59e0b" },
  frame: { title: "关键帧", color: "#e05a7a" },
  video: { title: "视频", color: "#1f2937" },
};

function CreativeNode({ data, id }: NodeProps<CreativeFlowNode>) {
  const onGenerate = useContext(ACTIONS);
  const meta = KIND_META[data.kind] ?? { title: data.kind, color: "#6b7285" };

  return (
    <div className="creative-node">
      <Handle type="target" position={Position.Left} />
      <div className="head">
        <span className="dot" style={{ background: meta.color }} />
        <span>{meta.title}</span>
      </div>
      <div className="title">{data.label}</div>
      {data.prompt && <div className="desc">{data.prompt}</div>}
      {data.kind === "frame" && data.uri && (
        <div className="media">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={data.uri} alt={data.label} />
        </div>
      )}
      {data.kind === "video" && data.uri && (
        <div className="media">
          <video src={data.uri} controls playsInline />
        </div>
      )}
      <div className="foot">
        <span className="ver">{data.version ? `v${data.version}` : ""}</span>
        {data.kind === "storyboard" && (
          <button className="btn" onClick={() => onGenerate(id, "image")}>
            生成关键帧
          </button>
        )}
        {data.kind === "frame" && (
          <button className="btn" onClick={() => onGenerate(id, "video")}>
            生成视频
          </button>
        )}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

interface Props {
  nodes: CreativeFlowNode[];
  edges: Edge[];
  onNodesChange: (changes: NodeChange<CreativeFlowNode>[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onGenerate: (nodeId: string, type: TaskType) => void;
}

export default function CanvasBoard({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onGenerate,
}: Props) {
  const nodeTypes = useMemo(() => ({ creative: CreativeNode }), []);
  const handleNodesChange = (changes: NodeChange[]) =>
    onNodesChange(changes as NodeChange<CreativeFlowNode>[]);

  return (
    <ACTIONS.Provider value={onGenerate}>
      <ReactFlow<CreativeFlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        fitView
        proOptions={{ hideAttribution: true }}
        minZoom={0.2}
        maxZoom={1.8}
      >
        <Background gap={18} size={1} />
        <Controls />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </ACTIONS.Provider>
  );
}

export function toFlowNodes(
  raw: Array<{ id: string; position: { x: number; y: number }; data: CreativeNodeData }>
): CreativeFlowNode[] {
  return raw.map((n) => ({
    id: n.id,
    type: "creative",
    position: n.position,
    data: n.data,
  }));
}

export function toFlowEdges(
  raw: Array<{ id: string; source: string; target: string }>
): Edge[] {
  return raw.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    animated: true,
  }));
}

export { applyNodeChanges, applyEdgeChanges };
