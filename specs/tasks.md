# Tasks: 分阶段实施清单

> 与 `docs/PROGRESS.md` 的 C5~C9 对应，每阶段按原子 commit 推进。

## P0 · 规格与底座（C5）
- [x] OpenSpec 规格：`specs/spec.md`、`design.md`、`tasks.md`
- [x] pnpm monorepo 骨架 + `.gitignore` + `.env.example` + `tsconfig.base.json`
- [x] Docker Compose（PostgreSQL + healthcheck）
- [x] PG schema + `scripts/migrate.mjs` 幂等迁移
- [x] `packages/shared` 共享类型、`apps/*` 占位骨架
- [x] 验证：`docker compose up -d` + `pnpm db:migrate` + `pnpm typecheck`（C5b 通过）

## P1 · Agent 主链路（C6）
- [x] `projects` / `sessions` / `messages` REST API
- [x] Fastify + SSE Hub（按 projectId 广播）
- [x] LangGraph Agent（plan → tool_call → summarize → respond）+ PostgresSaver
- [x] 工具：draft_story / create_character / create_scene / create_storyboard / revise_storyboard
- [x] 覆盖 S1、S2、S3（已冒烟验证）

## P2 · 画布与生成（C7）
- [x] Next.js App Router 三栏工作台
- [x] React Flow 5 类节点 + `canvas.patch` 增量更新
- [x] Worker（SKIP LOCKED）+ Mock Image / Video Provider
- [x] 资产版本快照与文件卷落盘
- [x] 覆盖 S4、S5（端到端冒烟通过，含 S7b 幂等）

## P3 · 稳定性与可观测（C8）
- [ ] 幂等键 + 指数退避重试 + 心跳超时回收（S7）
- [ ] `trace_spans` 埋点与任务卡片展示
- [ ] 覆盖 S6、S7

## P4 · 收尾包装（C9）
- [ ] README + 架构图
- [ ] `.devcontainer` / Codespaces 配置
- [ ] 端到端演示脚本（S1~S6）
