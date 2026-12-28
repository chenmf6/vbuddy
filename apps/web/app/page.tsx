"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, type ProjectRecord } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [actionError, setActionError] = useState("");
  const [creating, setCreating] = useState(false);

  const loadProjects = useCallback(() => {
    setLoadState("loading");
    api<ProjectRecord[]>("/projects")
      .then((list) => {
        setProjects(list);
        setLoadState("ready");
      })
      .catch(() => setLoadState("error"));
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  async function createProject() {
    setCreating(true);
    setActionError("");
    try {
      const res = await api<{ project: ProjectRecord }>("/projects", {
        method: "POST",
        body: JSON.stringify({ title: `动画项目 ${projects.length + 1}` }),
      });
      router.push(`/project/${res.project.id}`);
    } catch {
      setActionError("创建项目失败，请重试。");
      setCreating(false);
    }
  }

  return (
    <div>
      <header className="topbar">
        <div className="brand">V<span>Buddy</span></div>
        <span className="badge">AI 动画创作工作台</span>
      </header>
      <main className="home">
        <h1>项目</h1>
        <p className="lead">在一个画布里，把一句话创意变成故事、分镜、关键帧与动画视频。</p>
        <div style={{ marginBottom: 18 }}>
          <button className="btn primary" onClick={createProject} disabled={creating}>
            {creating ? "创建中…" : "+ New Project"}
          </button>
        </div>
        {actionError && <p style={{ color: "#b91c1c" }}>{actionError}</p>}
        {loadState === "error" && (
          <div style={{ color: "#b91c1c", display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
            <span>加载项目失败，请重试。</span>
            <button className="btn" onClick={loadProjects}>重试</button>
          </div>
        )}
        <div className="project-grid">
          {projects.map((p) => (
            <Link key={p.id} href={`/project/${p.id}`} className="project-card">
              <div style={{ fontWeight: 700, fontSize: 15 }}>{p.title}</div>
              <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 8 }}>
                {p.canvas_json?.nodes?.length ?? 0} 个节点 · {new Date(p.created_at).toLocaleString()}
              </div>
            </Link>
          ))}
          {loadState === "loading" && (
            <div style={{ color: "var(--muted)" }}>加载中…</div>
          )}
          {loadState === "ready" && projects.length === 0 && (
            <div style={{ color: "var(--muted)" }}>还没有项目，点上方按钮创建。</div>
          )}
        </div>
      </main>
    </div>
  );
}
