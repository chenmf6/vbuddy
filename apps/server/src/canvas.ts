import type { AssetKind, CanvasDocument } from "@vbuddy/shared";
import { query, withTransaction } from "./db.js";

export interface AssetRow {
  id: string;
  project_id: string;
  kind: AssetKind;
  node_id: string;
  version: number;
  uri: string | null;
  parent_id: string | null;
  content: Record<string, unknown>;
  created_at: string;
}

export interface ProjectRow {
  id: string;
  title: string;
  art_style: string;
  canvas_json: CanvasDocument;
  created_at: string;
  updated_at: string;
}

export function emptyCanvas(): CanvasDocument {
  return { nodes: [], edges: [] };
}

export async function getProject(projectId: string): Promise<ProjectRow | null> {
  const rows = await query<ProjectRow>(
    "SELECT * FROM projects WHERE id = $1",
    [projectId]
  );
  return rows[0] ?? null;
}

/** 在单事务内写资产版本快照 + 更新画布，返回新画布与资产行 */
export async function commitNodeAsset(params: {
  projectId: string;
  kind: AssetKind;
  nodeId: string;
  label: string;
  content: Record<string, unknown>;
  position: { x: number; y: number };
  edges?: Array<{ id: string; source: string; target: string }>;
  uri?: string | null;
}): Promise<{ asset: AssetRow; canvas: CanvasDocument }> {
  const {
    projectId,
    kind,
    nodeId,
    label,
    content,
    position,
    edges = [],
    uri = null,
  } = params;

  return withTransaction(async (client) => {
    const proj = await client.query<ProjectRow>(
      "SELECT * FROM projects WHERE id = $1 FOR UPDATE",
      [projectId]
    );
    const project = proj.rows[0];
    if (!project) throw new Error(`project not found: ${projectId}`);

    const ver = await client.query<{ next_version: number }>(
      "SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM assets WHERE project_id = $1 AND node_id = $2",
      [projectId, nodeId]
    );
    const version = ver.rows[0]?.next_version ?? 1;

    const prev = await client.query<{ id: string }>(
      "SELECT id FROM assets WHERE project_id = $1 AND node_id = $2 AND version = $3",
      [projectId, nodeId, version - 1]
    );
    const parentId = version > 1 ? (prev.rows[0]?.id ?? null) : null;

    const inserted = await client.query<AssetRow>(
      `INSERT INTO assets (project_id, kind, node_id, version, uri, parent_id, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
      [
        projectId,
        kind,
        nodeId,
        version,
        uri,
        parentId,
        JSON.stringify({ label, ...content }),
      ]
    );
    const asset = inserted.rows[0]!;

    const canvas: CanvasDocument = project.canvas_json ?? emptyCanvas();
    const idx = canvas.nodes.findIndex((n) => n.id === nodeId);
    const node = {
      id: nodeId,
      position,
      data: {
        kind,
        label,
        prompt: typeof content.prompt === "string" ? content.prompt : undefined,
        assetId: asset.id,
        version,
        uri: uri ?? undefined,
      },
    };
    if (idx >= 0) canvas.nodes[idx] = node;
    else canvas.nodes.push(node);

    for (const edge of edges) {
      if (!canvas.edges.some((e) => e.id === edge.id)) canvas.edges.push(edge);
    }

    await client.query(
      "UPDATE projects SET canvas_json = $2::jsonb, updated_at = now() WHERE id = $1",
      [projectId, JSON.stringify(canvas)]
    );

    return { asset, canvas };
  });
}
