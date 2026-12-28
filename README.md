# VBuddy · AI 动画创作工作台

在同一个 Project、同一块画布里，把一句话创意逐步推进为故事大纲、角色设定、场景、分镜、关键帧与动画视频；右侧 Agent 对话贯穿全程，支持「对话改画布」、实时状态推送、资产版本快照与全链路追踪。

模型与媒体生成层以 **Provider 抽象 + Mock 实现** 默认免 key 可跑，不依赖任何外部账号即可完成端到端演示。

---

## 1. 快速开始

### 1.1 本地一键启动

前置：Node 22、pnpm 10、Docker + Compose v2。

```bash
pnpm install                 # 安装依赖（首次）
docker compose up -d         # 起 PostgreSQL 16（含 healthcheck）
pnpm db:migrate              # 幂等建表与迁移
pnpm dev                     # 同时起 API(4000) + Worker + Web(3000)
```

打开 <http://localhost:3000>，新建项目后即可开始对话创作。

启动判定：`curl localhost:4000/health` 返回 `{"status":"ok","db":"up"}`，Web 渲染三栏工作台。

### 1.2 Codespaces / DevContainer 一键环境

仓库自带 `.devcontainer/`：打开 GitHub Codespaces，或用 VS Code Dev Containers 打开本目录，容器创建时自动执行 `post-create.sh`（install + migrate + typecheck + build），启动时执行 `start-dev.sh`（后台拉起 API + Worker + Web），转发 3000 端口即可访问。

API 已合并进 Next Route Handlers（同源 `/api`，`NEXT_PUBLIC_API_BASE=/api`），因此 Codespaces 转发域名下无需额外配置 CORS 或端口映射；本地 Fastify(4000) 仍保留作为独立 API / 隔离验收入口。

---

## 2. 架构

```mermaid
flowchart TB
  subgraph Web["Web · Next.js App Router"]
    UI["/project/[id] 三栏工作台<br/>资产树 | React Flow 画布 | Agent 对话"]
    SSE["SSE 客户端<br/>token / canvas.patch / task.status"]
    PROXY["/api/* 同源代理"]
    UI --> SSE
    UI --> PROXY
  end

  subgraph API["API · Fastify + LangGraph"]
    REST["REST: projects / sessions / messages<br/>assets / tasks / traces / files"]
    HUB["SSE Hub · 按 projectId 广播"]
    AGENT["LangGraph StateGraph<br/>plan → tool_call → summarize → respond"]
    CKPT["PostgresSaver(checkpointer)"]
    REST --> AGENT --> CKPT
    AGENT --> HUB
  end

  subgraph Worker["Worker ×N · PG SKIP LOCKED"]
    QUEUE["claimTask · FOR UPDATE SKIP LOCKED"]
    LEASE["心跳续约 / 租约超时回收"]
    RETRY["幂等键 / 指数退避 / 死信"]
    PROVIDER["Provider Registry<br/>MockImage(SVG) | MockVideo(ffmpeg MP4)"]
    QUEUE --> LEASE --> RETRY --> PROVIDER
  end

  subgraph PG["PostgreSQL 16 + 文件卷"]
    TABLES["7 张业务表 + 4 张 checkpoint 表"]
    FILES["storage/ · SVG / MP4"]
  end

  PROXY --> REST
  HUB --> SSE
  REST -->|事务内入队| QUEUE
  PROVIDER -->|写资产版本 + 画布 patch| TABLES
  PROVIDER --> FILES
  AGENT --> TABLES
  QUEUE --> TABLES
```

### 数据模型

| 表 | 关键字段 | 职责 |
|---|---|---|
| `projects` | id, title, art_style, canvas_json | 单 Project 承载全流程画布 |
| `sessions` | id, project_id, context_summary | 会话与上下文摘要 |
| `messages` | id, session_id, role, content, tool_calls, trace_id | 流式消息与工具调用 |
| `assets` | id, project_id, kind, node_id, version, uri, parent_id | 创作资产与版本快照 |
| `generation_tasks` | id, project_id, type, status, idempotency_key, attempt, locked_by, heartbeat_at, run_after | 异步任务队列主体 |
| `task_events` | id, task_id, event, detail | 状态流转日志 |
| `trace_spans` | id, trace_id, parent_id, name, latency_ms, status | 自研轻量可观测（root/child 树） |

另由 `PostgresSaver` 自动维护 4 张 LangGraph checkpoint 表，合计 12 张表。数据库访问使用原生 `pg` 连接池 + SQL migrations（`db/migrations/`）。

---

## 3. 核心流程

测试数据创意：「一只小红豆在清晨的街道上奔跑，最后跳进一杯冒着热气的咖啡里。」

| 步 | 动作 | 通过标志 |
|---|---|---|
| S1 | 对话发创意 | SSE 流式吐字 + `draft_story`/`create_character`/`create_scene` + 画布出 3 节点 |
| S2 | 「拆成 3 个分镜」 | 3 个 Shot 节点按序连线，`assets(kind=storyboard)` 3 行 |
| S3 | 「第 2 个分镜改俯拍」 | 同 node_id 生成 `version=2`，旧版本快照可查 |
| S4 | 第 1 分镜「生成关键帧」 | `generation_tasks` 状态机完整，SVG 落盘、画布显示 |
| S5 | 关键帧「生成 3 秒视频」 | ffmpeg 产出 MP4，画布可播放 |
| S6 | 全程观察 | 任务进度实时刷新；「链路追踪」抽屉展示同 trace_id 的 span 树与耗时 |

**S7 可靠性**：失败重试（指数退避 + `run_after`）、幂等键（重复点击命中同一 task）、心跳续约与僵死任务回收（`FOR UPDATE SKIP LOCKED` 抢占），支持多 Worker 并发无重复消费。

隔离验收脚本（独立库 `vbuddy_p3test` + 独立端口 4011，不影响开发库）：

```bash
node scripts/smoke-p3.mjs
```

---

## 4. 目录结构

```
vbuddy/
├─ AGENT.md                 # 工程协作约定（技术栈冻结 / 开发纪律）
├─ README.md                # 本文件
├─ docs/                    # ARCHITECTURE / ACCEPTANCE / PROGRESS
├─ specs/                   # OpenSpec 风格 spec / design / tasks
├─ db/migrations/           # SQL 迁移
├─ scripts/                 # migrate.mjs / dev.mjs / smoke-p3.mjs
├─ .devcontainer/           # Codespaces / DevContainer 一键环境
├─ apps/
│  ├─ web/                  # Next.js App Router + React Flow
│  ├─ server/               # Fastify API + LangGraph Agent + SSE Hub
│  └─ worker/               # 独立任务消费进程 + Provider 实现
├─ packages/shared/         # 前后端共享类型与 ServerEvent 协议
├─ docker-compose.yml
└─ .env.example
```

---

## 5. 环境变量

见 `.env.example`。关键变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DATABASE_URL` | `postgres://vbuddy:vbuddy@localhost:5432/vbuddy` | PostgreSQL 连接串（容器内指向 `postgres:5432`） |
| `API_PORT` / `WEB_PORT` | 4000 / 3000 | 服务端口 |
| `NEXT_PUBLIC_API_BASE` | `/api` | 前端 API 前缀；直连 Fastify 可设 `http://localhost:4000` |
| `API_BASE` | `http://localhost:4000` | Worker 回调 `/internal/task-event` 的地址；云端设为 CF Worker 域名 |
| `STORAGE_BACKEND` | `local` | `local` 写 `storage/assets/`；`supabase` 上传 Supabase Storage |
| `MOCK_FAIL_FIRST` | 0 | 设为 1 让首个生成任务失败一次，用于验证 S7a 重试 |
| `MOCK_PROVIDER_DELAY_MS` | 600 | 生图延时（毫秒），用于 SSE 可见性与并发压测 |
| `WORKER_POLL_MS` | 500 | Worker 轮询间隔 |
| `PGSSL` / `PG_POOL_MAX` | 自动 / 5~10 | 托管 PG 自动启用 SSL 并收敛连接池 |

云端专用变量（`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_STORAGE_BUCKET`、`HYPERDRIVE`）见 `.env.cloud.example` 与 `scripts/deploy-cloud.sh`。

---

## 6. 工程边界

- 可观测保持自研 `trace_spans`，不引入外部可观测平台、不做评测集 / Prompt 优化服务
- 模型层保持 Provider 抽象 + Mock 实现，不接入多家真实模型、不做计费
- 不做用户注册登录 / 多租户 / 权限；演示用单一 `DEMO_USER_ID`
- 不做视频时间线剪辑 / 音频 / 字幕，不做假异步（前端 `setTimeout` 模拟任务）
