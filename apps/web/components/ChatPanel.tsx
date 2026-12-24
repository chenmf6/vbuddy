"use client";

import { useState } from "react";
import type { MessageRecord, TaskRecord } from "@/lib/api";

interface Props {
  messages: MessageRecord[];
  streaming: string;
  tasks: TaskRecord[];
  onSend: (text: string) => void;
}

const STATUS_LABEL: Record<string, string> = {
  pending: "排队中",
  running: "生成中",
  succeeded: "已完成",
  failed: "失败",
  canceled: "已取消",
};

export default function ChatPanel({ messages, streaming, tasks, onSend }: Props) {
  const [text, setText] = useState("");

  function submit() {
    const value = text.trim();
    if (!value) return;
    onSend(value);
    setText("");
  }

  return (
    <>
      <div className="panel-body">
        <div style={{ fontWeight: 600, marginBottom: 12 }}>对话创作</div>
        {messages.map((m) => (
          <div className={`msg ${m.role === "user" ? "user" : ""}`} key={m.id}>
            <div className="who">{m.role === "user" ? "我" : "Agent"}</div>
            <div className="bubble">{m.content || (m.tool_calls?.length ? "（已执行工具）" : "")}</div>
            {m.tool_calls?.length > 0 && (
              <div className="tools">
                ⚙ {m.tool_calls.map((t) => t.name).join(" · ")}
              </div>
            )}
          </div>
        ))}
        {streaming && (
          <div className="msg">
            <div className="who">Agent</div>
            <div className="bubble">{streaming}</div>
          </div>
        )}
      </div>

      <div className="tasks">
        <div style={{ fontWeight: 600, marginBottom: 6 }}>生成任务</div>
        {tasks.length === 0 && <div style={{ color: "var(--muted)" }}>暂无任务</div>}
        {tasks.map((t) => (
          <div className="task-card" key={t.id}>
            <div className="row">
              <span>
                {t.type === "image" ? "关键帧" : "视频"} · {t.payload?.label ?? t.payload?.nodeId ?? ""}
              </span>
              <span className={`status-${t.status}`}>{STATUS_LABEL[t.status] ?? t.status}</span>
            </div>
            <div className="row" style={{ color: "var(--muted)", fontSize: 11, marginTop: 3 }}>
              <span>attempt {t.attempt}/{t.max_attempts}</span>
              <span>
                {(() => {
                  const ok = t.events?.find((e) => e.event === "succeeded");
                  const dur = ok?.detail?.durationMs;
                  if (typeof dur === "number") return `${t.events?.length ?? 0} 条事件 · ${dur}ms`;
                  const first = t.events?.[0]?.created_at;
                  const last = t.events?.[t.events.length - 1]?.created_at;
                  if (first && last) {
                    const ms = new Date(last).getTime() - new Date(first).getTime();
                    if (ms > 0) return `${t.events?.length ?? 0} 条事件 · ${ms}ms`;
                  }
                  return `${t.events?.length ?? 0} 条事件`;
                })()}
              </span>
            </div>
            {t.error && <div className="err">{t.error}</div>}
          </div>
        ))}
      </div>

      <div className="composer">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
          placeholder="输入创意或指令，Cmd+Enter 发送…"
        />
        <button className="btn primary" onClick={submit} disabled={!text.trim()}>
          发送
        </button>
      </div>
    </>
  );
}
