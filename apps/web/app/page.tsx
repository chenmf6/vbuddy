"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type ProjectRecord } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api<ProjectRecord[]>("/projects")
      .then(setProjects)
      .catch((e) => setError(String(e)));
  }, []);

  async function createProject() {
    setCreating(true);
    setError("");
    try {
      const res = await api<{ project: ProjectRecord }>("/projects", {
        method: "POST",
        body: JSON.stringify({ title: `动画项目 ${projects.length + 1}` }),
      });
      router.push(`/project/${res.project.id}`);
    } catch (e) {
      setError(String(e));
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
        {error && <p style={{ color: "#b91c1c" }}>{error}</p>}
        <div className="project-grid">
          {projects.map((p) => (
            <Link key={p.id} href={`/project/${p.id}`} className="project-card">
              <div style={{ fontWeight: 700, fontSize: 15 }}>{p.title}</div>
              <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 8 }}>
                {p.canvas_json?.nodes?.length ?? 0} 个节点 · {new Date(p.created_at).toLocaleString()}
              </div>
            </Link>
          ))}
          {!error && projects.length === 0 && (
            <div style={{ color: "var(--muted)" }}>还没有项目，点上方按钮创建。</div>
          )}
        </div>
      </main>
    </div>
  );
}
