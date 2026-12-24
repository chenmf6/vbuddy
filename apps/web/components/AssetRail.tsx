"use client";

import type { AssetRecord } from "@/lib/api";

const LABELS: Record<string, string> = {
  story: "故事",
  character: "角色",
  scene: "场景",
  storyboard: "分镜",
  frame: "关键帧",
  video: "视频",
};

export default function AssetRail({ assets }: { assets: AssetRecord[] }) {
  const groups = new Map<string, AssetRecord[]>();
  for (const a of assets) {
    const list = groups.get(a.kind) ?? [];
    list.push(a);
    groups.set(a.kind, list);
  }

  return (
    <div className="panel-body">
      {assets.length === 0 && (
        <div style={{ color: "var(--muted)", fontSize: 12 }}>
          暂无资产，在右侧输入创意开始创作。
        </div>
      )}
      {Array.from(groups.entries()).map(([kind, list]) => (
        <div className="kind-group" key={kind}>
          <div className="kind-title">
            {LABELS[kind] ?? kind} ({list.length})
          </div>
          {list.map((a) => {
            const title = String(a.content?.label ?? a.node_id);
            return (
              <div className="asset-item" key={a.id}>
                <div style={{ fontWeight: 600 }}>{title}</div>
                <div className="sub">
                  {a.node_id} · v{a.version}
                  {a.uri ? " · 已生成" : ""}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
