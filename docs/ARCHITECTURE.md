# 架构设计

> 从项目方案中提纯的工程内容，仅描述系统本身。技术栈冻结清单见 `../AGENT.md` §2。

---

## 1. 分层架构

```
┌──────────────────────────────────────────────────────────────────┐
│ Next.js App Router (Web)                                         │
│  ├─ /project/[id]  三栏：左资产树 | 中 React Flow 画布 | 右 Agent 对话 │
│  └─ SSE 客户端（流式 token + 任务进度增量渲染 + 断线重连）          │
└───────────────────────────┬──────────────────────────────────────┘
                            │ HTTP / SSE
┌───────────────────────────▼──────────────────────────────────────┐
│ Fastify API 服务                                                 │
│  ├─ REST：projects / sessions / messages / assets / tasks          │
│  ├─ SSE Hub：按 projectId 广播 token、tool_call、task.status        │
│  └─ LangGraph Agent（checkpointer = PostgresSaver）                │
│       节点：plan → tool_call → summarize → respond                 │
└──────────────┬───────────────────────────────┬───────────────────┘
               │ 入队（事务内写 tasks）          │ 读状态/资产
┌──────────────▼───────────────────────────────▼───────────────────┐
│ Worker 进程 ×N（PG SKIP LOCKED 抢占）                             │
│  ├─ 状态机：pending → running → succeeded / failed / canceled      │
│  ├─ 幂等键 idempotency_key + 指数退避重试 + 心跳超时回收            │
│  └─ Provider Registry ──▶ MockProvider | 真实适配器(预留)          │
└──────────────┬───────────────────────────────────────────────────┘
               │
┌──────────────▼───────────────────────────────────────────────────┐
│ PostgreSQL（业务表 + 任务队列表 + LangGraph checkpoints + trace）   │
│ 文件卷：assets（关键帧 PNG/SVG、视频 MP4）                           │
└──────────────────────────────────────────────────────────────────┘
```

---

## 2. 数据模型（7 张业务表 + 4 张 checkpoint 表）

| 表 | 关键字段 | 说明 |
|---|---|---|
| `projects` | id, title, art_style, canvas_json, created_at | 单 Project 承载全流程 |
| `sessions` | id, project_id, title, context_summary | 会话与上下文压缩摘要 |
| `messages` | id, session_id, role, content, tool_calls, trace_id | 流式消息与工具调用记录 |
| `assets` | id, project_id, kind(story/character/scene/storyboard/frame/video), node_id, version, uri, parent_id | 创作资产 + 版本快照 |
| `generation_tasks` | id, project_id, asset_id, type, status, idempotency_key, attempt, max_attempts, payload, error, locked_by, heartbeat_at, run_after | 异步任务队列主体 |
| `task_events` | id, task_id, event, detail, created_at | 状态流转与排障日志 |
| `langgraph_checkpoints` | 框架托管 | Agent 状态持久化与中断恢复 |
| `trace_spans` | id, trace_id, parent_id, name, input, output, latency_ms, status | 自研轻量可观测，不依赖外部服务 |

---

## 3. 三个关键工程点

1. **Agent 改画布闭环**：LangGraph 的 tool 直接写 `assets` + `projects.canvas_json`，SSE 推 `canvas.patch`，前端 React Flow 增量更新。
2. **可靠异步任务**：事务内「建任务 + 出队可见」，Worker 用 `FOR UPDATE SKIP LOCKED` 无重复消费，`idempotency_key` 防重试重复生成，`heartbeat_at` 超时由协调器回收 `running` 任务，指数退避 + 死信。
3. **可观测闭环**：每次请求生成 `trace_id` 贯穿 API → LangGraph → Tool → Task → Provider，`trace_spans` 记录输入输出与耗时，前端任务卡片展示失败原因与重试按钮。

---

## 4. 目录约定

```
vbuddy/
├─ AGENT.md / README.md  # 协作约定 / 仓库门面
├─ docs/                 # 本目录：架构、验收、进度
├─ specs/                # OpenSpec 风格 spec / design / tasks
├─ db/
│  ├─ migrations/        # 本地 / 云端通用 SQL 迁移（7 业务表）
│  └─ supabase/          # Supabase Storage bucket + RLS 策略
├─ scripts/              # migrate.mjs / dev.mjs / smoke-p3.mjs / deploy-cloud.sh
├─ .devcontainer/        # Codespaces / DevContainer 一键环境
├─ apps/
│  ├─ web/               # Next.js App Router + React Flow + /api Route Handlers
│  │                     #   + wrangler.jsonc / open-next.config.ts (Cloudflare Workers)
│  ├─ server/            # 传输无关 API 内核(handlers) + LangGraph Agent + SSE Hub + Fastify 薄入口
│  └─ worker/            # 独立任务消费进程 + Provider + 存储适配 + Dockerfile
├─ packages/
│  └─ shared/            # 前后端共享类型与 ServerEvent 协议
├─ docker-compose.yml          # 本地 PG
├─ docker-compose.worker.yml   # 常驻 Worker + ffmpeg 容器
├─ .env.example / .env.cloud.example
└─ .nvmrc
```

## 5. 双运行时部署形态

- **本地 / DevContainer**：`pnpm dev` 起 Fastify(4000) + Worker + Web(3000)；Web 的 `/api/*` 与 Fastify 共用 `apps/server/src/handlers.ts` 同一业务内核，端行为一致。
- **云端（ADR-001 收敛形态，落地规格见 `DEPLOYMENT_DESIGN.md`）**：CF Workers（`runtime="nodejs"` + `@opennextjs/cloudflare`）承载 Next Web + `/api` Route Handlers + **请求内 SSE**（Agent 在该请求生命周期内跑完，消解 isolate 回收与跨实例订阅失效；收尾写操作用 `waitUntil`，跨 isolate 的任务终态由前端轮询 `/projects/:id/tasks` 兜底）；`db.ts` 在调用时惰性读 Hyperdrive 连接串，每请求新建 `pg.Client` / checkpointer `pg.Pool`，经 Hyperdrive 连 Supabase Session Pooler 5432；常驻 Node 宿主跑 Worker + ffmpeg，产物上传 Supabase Storage 并回调 `${API_BASE}/internal/task-event`（`API_BASE` 须带 `/api`）。`VBUDDY_RUNTIME`、`STORAGE_BACKEND`、`DATABASE_URL`、`API_BASE` 切换形态，无业务代码分叉。

> 决策依据与验证门实测见 `adr/0001-cloudflare-deployment-architecture.md`；每请求数据库连接、Checkpointer 注入、请求内 SSE（chat）、常驻容器代码/编排、任务轮询兜底与防休眠 ping（GitHub Actions）已落地；常驻容器线上部署与观察期外部媒体 API 评估为 ADR §7 待实施项。
