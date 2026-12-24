import type { CanvasDocument } from "@vbuddy/shared";
import { commitNodeAsset, getProject } from "../canvas.js";
import { query } from "../db.js";

export interface ToolContext {
  projectId: string;
  traceId: string;
  parentSpanId?: string;
  emit: (event: import("@vbuddy/shared").ServerEvent) => void;
}

export interface ToolCallSpec {
  name: ToolName;
  args: Record<string, unknown>;
}

export type ToolName =
  | "draft_story"
  | "create_character"
  | "create_scene"
  | "create_storyboard"
  | "revise_storyboard";

export interface ToolResult {
  name: ToolName;
  args: Record<string, unknown>;
  summary: string;
  canvas: CanvasDocument;
}

const POS = {
  story: { x: 60, y: 220 },
  character: { x: 340, y: 80 },
  scene: { x: 340, y: 360 },
  shot: (i: number) => ({ x: 640 + i * 260, y: 220 }),
};

async function apply(
  ctx: ToolContext,
  spec: ToolCallSpec,
  fn: () => Promise<Omit<Parameters<typeof commitNodeAsset>[0], "projectId">>
): Promise<ToolResult> {
  const started = Date.now();
  const { canvas } = await commitNodeAsset({ projectId: ctx.projectId, ...(await fn()) });
  ctx.emit({
    type: "tool_call",
    traceId: ctx.traceId,
    name: spec.name,
    args: spec.args,
  });
  ctx.emit({ type: "canvas.patch", traceId: ctx.traceId, patch: { nodes: canvas.nodes, edges: canvas.edges } });
  await query(
    `INSERT INTO trace_spans (trace_id, parent_id, name, input, output, latency_ms, status)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, 'ok')`,
    [ctx.traceId, ctx.parentSpanId ?? null, `tool.${spec.name}`, JSON.stringify(spec.args), JSON.stringify({ summary: `${spec.name}: ok` }), Date.now() - started]
  );
  return { name: spec.name, args: spec.args, summary: `${spec.name}: ok`, canvas };
}

export async function executeTool(
  ctx: ToolContext,
  spec: ToolCallSpec
): Promise<ToolResult> {
  switch (spec.name) {
    case "draft_story": {
      const prompt = String(spec.args.prompt ?? "");
      const title = String(spec.args.title ?? "故事大纲");
      return apply(ctx, spec, async () => ({
        kind: "story",
        nodeId: "story-1",
        label: title,
        content: { prompt, text: prompt },
        position: POS.story,
      }));
    }
    case "create_character": {
      const name = String(spec.args.name ?? "主角");
      const description = String(spec.args.description ?? "");
      const idx = Number(spec.args.index ?? 1);
      return apply(ctx, spec, async () => ({
        kind: "character",
        nodeId: `character-${idx}`,
        label: name,
        content: { prompt: description, description },
        position: { x: POS.character.x, y: POS.character.y + (idx - 1) * 180 },
      }));
    }
    case "create_scene": {
      const name = String(spec.args.name ?? "场景");
      const description = String(spec.args.description ?? "");
      return apply(ctx, spec, async () => ({
        kind: "scene",
        nodeId: "scene-1",
        label: name,
        content: { prompt: description, description },
        position: POS.scene,
      }));
    }
    case "create_storyboard": {
      const shots = Array.isArray(spec.args.shots)
        ? (spec.args.shots as Array<Record<string, unknown>>)
        : [];
      const canvas = (await getProject(ctx.projectId))?.canvas_json;
      const last = await shots.reduce<Promise<ToolResult>>(
        async (prevPromise, shot, i) => {
          await prevPromise;
          return apply(
            ctx,
            { name: "create_storyboard", args: { ...shot, index: i + 1 } },
            async () => ({
              kind: "storyboard",
              nodeId: `shot-${i + 1}`,
              label: String(shot.title ?? `分镜 ${i + 1}`),
              content: {
                prompt: String(shot.description ?? ""),
                camera: String(shot.camera ?? "平视"),
                index: i + 1,
              },
              position: POS.shot(i),
              edges:
                i === 0
                  ? canvas?.nodes.some((n) => n.id === "scene-1")
                    ? [{ id: "e-scene-shot1", source: "scene-1", target: "shot-1" }]
                    : []
                  : [
                      {
                        id: `e-shot${i}-shot${i + 1}`,
                        source: `shot-${i}`,
                        target: `shot-${i + 1}`,
                      },
                    ],
            })
          );
        },
        Promise.resolve({ name: "create_storyboard", args: {}, summary: "", canvas: { nodes: [], edges: [] } })
      );
      return last;
    }
    case "revise_storyboard": {
      const nodeId = String(spec.args.nodeId ?? "shot-2");
      const camera = String(spec.args.camera ?? "俯拍");
      const description = String(spec.args.description ?? camera);
      const idx = Number(nodeId.split("-")[1] ?? 2);
      return apply(ctx, spec, async () => ({
        kind: "storyboard",
        nodeId,
        label: `分镜 ${idx} · ${camera}`,
        content: { prompt: description, camera, index: idx },
        position: POS.shot(idx - 1),
      }));
    }
    default:
      throw new Error(`unknown tool: ${spec.name}`);
  }
}
