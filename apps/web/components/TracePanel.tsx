"use client";

import { useState } from "react";
import type { TraceSpanRecord } from "@/lib/api";

interface Props {
  traces: TraceSpanRecord[];
  onRefresh: () => void;
}

/** 按 trace_id 分组，以 parent_id 组织 span 树，展示 latency_ms（S6 可观测） */
export default function TracePanel({ traces, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const byTrace = new Map<string, TraceSpanRecord[]>();
  for (const s of traces) {
    const list = byTrace.get(s.trace_id) ?? [];
    list.push(s);
    byTrace.set(s.trace_id, list);
  }
  const traceIds = [...byTrace.keys()].sort((a, b) => {
    const ta = byTrace.get(a)?.[0]?.created_at ?? "";
    const tb = byTrace.get(b)?.[0]?.created_at ?? "";
    return tb.localeCompare(ta);
  });

  function renderSpan(spans: TraceSpanRecord[], span: TraceSpanRecord, depth: number) {
    return (
      <div key={span.id}>
        <div className="trace-row" style={{ marginLeft: depth * 14 }}>
          <span className="trace-name">{span.name}</span>
          <span className={`trace-status status-${span.status === "ok" ? "succeeded" : span.status}`}>
            {span.status}
          </span>
          <span className="trace-latency">{span.latency_ms ?? "—"}ms</span>
        </div>
        {spans
          .filter((s) => s.parent_id === span.id)
          .map((child) => renderSpan(spans, child, depth + 1))}
      </div>
    );
  }

  return (
    <>
      <button className="btn" onClick={() => { setOpen(!open); onRefresh(); }}>
        链路追踪 ({traceIds.length})
      </button>
      {open && (
        <div className="trace-drawer">
          <div className="panel-head">
            <span>Trace Spans · {traces.length} 条</span>
            <button className="btn" onClick={() => setOpen(false)}>关闭</button>
          </div>
          <div className="panel-body">
            {traceIds.length === 0 && <div style={{ color: "var(--muted)" }}>暂无追踪数据</div>}
            {traceIds.map((tid) => {
              const spans = byTrace.get(tid) ?? [];
              // 根 span：parent_id 为 null 或 parent 不在本 trace 内
              const ids = new Set(spans.map((s) => s.id));
              const roots = spans.filter((s) => !s.parent_id || !ids.has(s.parent_id));
              const total = spans.reduce((acc, s) => Math.max(acc, s.latency_ms ?? 0), 0);
              return (
                <div className="trace-group" key={tid}>
                  <div
                    className="trace-group-head"
                    onClick={() => setSelected(selected === tid ? null : tid)}
                  >
                    <span>trace {tid.slice(0, 8)}</span>
                    <span className="trace-latency">{spans.length} spans · {total}ms</span>
                  </div>
                  {selected === tid && (
                    <div className="trace-tree">
                      {roots.map((s) => renderSpan(spans, s, 0))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
