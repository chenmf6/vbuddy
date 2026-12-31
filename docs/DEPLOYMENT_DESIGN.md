# 云端部署设计方案

> 把 `adr/0001-cloudflare-deployment-architecture.md` 的决策转成工程落地规格。本文只描述系统本身，决策理由与备选见 ADR。
> **代码基线**：`main` = C10（`52b94ed`）；本文标注「已落地」的项在 C10 已实现，标注「待实施」的项是 ADR-001 §7 的实施清单，尚未进入代码。

---

## 1. 部署拓扑与组件职责

| 组件 | 承载 | 职责 | 状态 |
|---|---|---|---|
| Cloudflare Workers（`vbuddy`） | `@opennextjs/cloudflare` + `nodejs_compat` | Next Web 静态层 + `/api/*` Route Handlers + 请求内 SSE + LangGraph Agent | 已部署（C10） |
| Hyperdrive binding（`HYPERDRIVE`） | Cloudflare → Supabase Session Pooler 5432 | 请求内提供 `connectionString`，底层维护源库连接池 | 已配置 |
| Supabase PostgreSQL | Session Pooler 5432（禁 Transaction Pooler 6543） | 7 业务表 + 4 checkpoint 表 + `trace_spans`；已内置 RLS | 已就绪 |
| Supabase Storage | public bucket `vbuddy-assets` | 关键帧 PNG/SVG、视频 MP4 产物；publishable key + `storage.objects` 策略 | 已就绪 |
| 进度兜底 | 前端 `/projects/:id/tasks` 轮询（Supabase Realtime 为可选升级） | 跨 isolate 刷新任务终态，刷新页面后仍可看到在跑任务 | 已落地 |
| 常驻 Node Worker 容器 | Fly.io / Railway 免费档 + `docker-compose.worker.yml` + `scripts/deploy-worker.sh` | 消费 `generation_tasks`，执行 ffmpeg 合成，上传产物并回调 `${API_BASE}/internal/task-event` | 配置就绪，线上待部署 |
| GitHub Actions | 定时 ping | `.github/workflows/keep-awake.yml` 每 5 天访问 `/api/health`，避免 Supabase 免费档 7 天休眠 | 已落地 |

**环境变量切换形态**：`VBUDDY_RUNTIME=cloudflare` 跳过 `.env` 文件读取；`STORAGE_BACKEND`（`local` / `supabase`）、`DATABASE_URL`、`API_BASE` 控制运行时分叉，业务代码不复制。

---

## 2. API 与 SSE 契约（D1）

### 2.1 传输入口

`apps/web/app/api/[...path]/route.ts` 固定 `runtime = "nodejs"`、`dynamic = "force-dynamic"`（V1 实测：`edge` 在 OpenNext 探针中 500，`nodejs` 真流式 `buffered:false`）。同源 `/api/*` 调 `@vbuddy/server/kernel` 的 `handleApi()`，与本地 Fastify 共用同一套 `handlers.ts` 业务内核。

| 路由 | 方法 | 承载 |
|---|---|---|
| `/api/projects` 等 CRUD | GET / POST / PATCH | Cloudflare Workers → `handleApi` |
| `/api/projects/:id/events` | GET | 跨请求 SSE 订阅（内存 Map，仅承载 `task.status`） |
| `/api/sessions/:id/chat` | POST | 请求内 SSE 流，Agent 在流生命周期内执行并逐块推送 |
| `/api/generate` | POST | 建 `generation_tasks` + `status=pending`，返回 `202 + taskId` |
| `/internal/task-event` | POST | 常驻容器回调，推送任务进度 |

### 2.2 实施状态（D1 已落地）

| 点 | 实现 |
|---|---|
| chat 执行（G1） | `handlers.ts` `createChatStream()` 返回 `ReadableStream`，`runAgent` 在该请求内 `await`，emit 直推流、结束关流；不再 `void runAgent` |
| 主对话广播（G2） | chat 的 `token` / `tool_call` / `canvas.patch` / `error` 不再走内存 `subscribers` Map，由请求内 SSE 直推前端 `fetch` 读取器；G1/G2 对主对话消解 |
| 任务状态通道 | `/projects/:id/events`（内存 Map）在本地承载实时 `task.status`；云端跨 isolate 由 `Workbench` 轮询 `/projects/:id/tasks` 兜底（§4） |
| 传输适配 | Next `route.ts` 与 Fastify `routes.ts` 共用 `handleApi()` 返回的 `stream` 字段，本地与云端行为一致 |
| 收尾写操作 | 当前 `runAgent` 全部 DB 写在流内 `await` 完成；流关闭后新增写操作用 `ctx.waitUntil()` |
| 刷新后进度 / 客户端断连 | 轮询兜底已落地；任务表 `status='interrupted'` 落库为后续项 |

**约束**：请求内 SSE 意味着整个 Agent 生命周期算**一次** Workers invocation，活跃 CPU 累加进同一 10ms 预算。V2 实测纯计算 `<1ms`，当前有余量；扩展 CPU 密集逻辑前必须用 `onSegment` 打点复测。

---

## 3. 数据库连接与 Checkpointer（D3）

### 3.1 每请求数据库连接（已落地）

`apps/server/src/db.ts`：Workers 禁止跨请求持有 I/O，**不得全局复用 `pg.Pool`**。

- `cfHyperdriveUrl()` 在 `query()` / `withTransaction()` **调用时**惰性读 `globalThis[Symbol.for("__cloudflare-context__")].env.HYPERDRIVE.connectionString`（OpenNext AsyncLocalStorage 注入），兼容原生 Worker 的 `globalThis.HYPERDRIVE`；模块顶层求值恒为 `undefined`
- 命中 Hyperdrive 时：`new pg.Client({ connectionString: hurl })` → `connect()` → 执行 → `finally end()`；底层连接池由 Hyperdrive 维护
- 未命中（本地 Fastify / 常驻容器）：走模块级 `pool`，托管 PG 自动 `ssl: { rejectUnauthorized: false }`

### 3.2 Checkpointer 注入（已落地）

`apps/server/src/agent/graph.ts` 的 `getCheckpointer()` 返回 `CheckpointerHandle { saver, close }`：

- 命中 Hyperdrive（Cloudflare Workers）：每请求 `new pg.Pool({ connectionString: cfHyperdriveUrl() })` → `new PostgresSaver(pool)` → `await saver.setup()`；`runAgent()` 在 `finally` 中 `await close()` 释放该请求专属 pool；构造失败时先 `end()` 再抛错
- 未命中（本地 Fastify / 常驻容器）：复用模块级单例 `PostgresSaver.fromConnString(DATABASE_URL)` 与共享 `pool`，`close()` 为空操作，零回归
- 不引入 `@neondatabase/serverless` / Drizzle adapter，不降级到 `MemorySaver` 或 DO SQLite（V3 已证伪该必要性）
- V3 实测：`setup 549ms / put 261ms / get 267ms / 总 1077ms`，写后读回 checkpoint `v=1`；`hyperdrive.inRequest=true`，host `…workers.alt:5432`
- 迁移注意：`db/supabase/001_storage.sql` 不含 `alter table storage.objects ...`（Supabase 已内置 RLS，执行会报 `42501`）

---

## 4. 异步任务与产物回写（D2，已落地代码与编排）

Workers 无子进程、无 `tmpdir()`，`apps/worker` 的 `execFile(ffmpegBin)` 无法在其中运行。

1. `POST /api/generate` 在事务内建 `generation_tasks` 行（`idempotency_key` 防重），返回 `202 + taskId`
2. 常驻 Node Worker 容器（`docker-compose.worker.yml` + `.env.cloud.example` + `scripts/deploy-worker.sh`）用 `FOR UPDATE SKIP LOCKED` 抢占 `pending` 任务，**复用现有 `processOne()` 函数体**，仅替换触发方式；`VBUDDY_RUNTIME=cloudflare` 跳过本地 `.env` 读取
3. 产物落临时文件后上传 Supabase Storage `vbuddy-assets`（publishable key + RLS），`notifyServer()` 向 `${API_BASE}/internal/task-event` 回调。**关键配置**：云端 `API_BASE` 必须带 `/api` 后缀（Next Route Handlers 挂在 `/api/*`），`deploy-worker.sh` 启动前强制校验；回调非 2xx 打警告
4. **跨 isolate 进度闭环**：`/internal/task-event` 在 Cloudflare 上会命中随机 isolate，无法送达另一 isolate 的 `/events` 长连接。前端 `Workbench.tsx` 在存在 `pending`/`running` 任务时每 1.5s 轮询 `/projects/:id/tasks`，任务进入终态时 `reload()` 刷新画布与资产（本地 Fastify 单进程 SSE 仍即时生效）。Supabase Realtime 作为 ADR 预留的可选升级，当前不引入额外依赖
5. 可靠性沿用本地实现：心跳租约、超时回收 `running`、指数退避、幂等键、死信
6. **观察期（1 周）**：评估外部媒体生成 API 替换 ffmpeg；若可行，D2 收敛为「纯 Cloudflare + 外部 API」，消除第二套部署

**契约冒烟基线**（mock Supabase Storage + mock 回调端点，`STORAGE_BACKEND=supabase`）：上传路径 `/storage/v1/object/vbuddy-assets/:projectId/:taskId.svg`、`Bearer + apikey` publishable key、`x-upsert: true`、public URI 回写 `assets.uri`、回调 `/api/internal/task-event` 带 `status=succeeded`，6/6 通过。

Cloudflare 侧暂不引入 Workflows / Queues；如后续启用 Queues，按免费档 24h 保留期 + 重试余量规划（安全容量约 1,500–2,000 条/天）。

---

## 5. 运行时适配层（待实施）

将三处 Runtime 分叉点抽出 `Runtime` 接口，本地与 Cloudflare 各一份实现，按 `VBUDDY_RUNTIME` 切换：

| 能力 | 本地实现 | Cloudflare 实现 |
|---|---|---|
| `schedule`（任务触发） | 轮询 `generation_tasks` | 建 task 返回 202，交常驻容器 |
| `publish`（事件广播） | `subscribers` Map + Fastify SSE | 请求内 SSE 直推 + `waitUntil` 收尾 |
| `subscribe`（进度订阅） | SSE `/events` | 请求内 SSE（chat）+ 任务表轮询（`/tasks`） |

---

## 6. 配置与部署步骤

### 6.1 变量分类（关键坑）

| 类别 | 配置项 | 位置 |
|---|---|---|
| Build-time Secret | `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | Dashboard Build settings，缺则 `build:cf` 失败 |
| Runtime Variables | `VBUDDY_RUNTIME`、`STORAGE_BACKEND`、`SUPABASE_STORAGE_BUCKET` | `wrangler.jsonc` `vars`（`keep_vars: true`） |
| Runtime Secrets | `DATABASE_URL`、`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY` | Dashboard 或 `wrangler secret put`；切分支 build 不清空 |
| Binding | `HYPERDRIVE` | `wrangler.jsonc` 指向真实 Hyperdrive ID |

`apps/web/wrangler.jsonc` 的 `keep_vars: true` 保证 Dashboard 部署不清空已配置变量。

### 6.2 部署命令

```bash
# Cloudflare 侧（Web + API + SSE）
bash scripts/deploy-cloud.sh          # 内部执行 pnpm --filter @vbuddy/web deploy:cf

# 常驻 Worker 宿主（另起，Node 容器 + ffmpeg）
cp .env.cloud.example .env            # 填 Supabase Session Pooler / API_BASE(带 /api) / SUPABASE_*
bash scripts/deploy-worker.sh         # 校验 5432 / /api 前缀 / SUPABASE_* 后 compose up
```

`build:cf` 前置编译 `shared` / `server`；首次部署前需 `pnpm install`（须在用户终端执行，CLI 环境受文件系统代理限制）并在 `apps/web` 下用 `pnpm exec wrangler`（Node ≥22.19/24）。

### 6.3 免费常驻宿主部署（2026-12 现行免费档）

两平台均用 `apps/worker/Dockerfile`（build context 为仓库根，需 `pnpm-lock.yaml` + workspace 配置）。免费档政策以官网为准，此处为 2026-12-31 核验值。

| 平台 | 免费档 | 常驻可行性 | 推荐度 |
|---|---|---|---|
| **Railway Free** | $0/月含 $5 用量额度，免信用卡；1 project / 3 services，每服务 1 vCPU / 0.5GB RAM | 容器空闲 5~10 分钟休眠，但**按出站流量判定**；Worker 每 500ms 轮询 Supabase 属持续出站 → 保活。0.5GB 常驻内存约 $5/月、CPU 多处于 sleep 几乎不计，紧贴额度 | ⭐ 首选（免卡） |
| **Fly.io Free** | $0/月含 $5 用量额度，需绑卡；最多 3 Machines；shared-cpu-1x 256MB 常驻 ≈ $2.19/月 | `fly.worker.toml` 无 `http_service` 不会自动停机；须 `fly scale count 1` 避免默认多机超额度 | 备选（额度余量更大） |

**Railway Free 步骤**：New Project → Empty → Add Service → Deploy from GitHub Repo（选 `chenmf6/vbuddy`、`dev-cloud` 分支）→ Settings → Build 设 Root Directory `.`、Dockerfile Path `apps/worker/Dockerfile` → Variables 填 `.env.cloud.example` 全部项（`API_BASE` 须带 `/api`）→ Deploy，日志出现 `[worker] started, polling tasks every 500ms` 即成功。

**Fly.io Free 步骤**：安装 `flyctl` 并 `fly auth login` → `fly apps create vbuddy-worker` → `fly secrets set DATABASE_URL='...' API_BASE='https://vbuddy.<sub>.workers.dev/api' SUPABASE_URL='...' SUPABASE_PUBLISHABLE_KEY='...'` → `fly deploy -c fly.worker.toml` → `fly scale count 1`。

**防休眠 ping**：`.github/workflows/keep-awake.yml` 定时触发仅对仓库默认分支生效；合入 `main` 前可在 Actions 页选 `dev-cloud` 分支手动运行（workflow_dispatch）。可用 Repository variable `VBUDDY_API_BASE` 覆盖默认线上域名。

---

## 7. 验证基线

### 7.1 三项验证门实测（2026-12-29，独立探针 Worker）

| 门 | 实测 | 结论 |
|---|---|---|
| V1 | `nodejs` 200 NDJSON 8 块，首块 447ms、块间 19/82/49/50/63/87/50ms、总 887ms、`buffered:false`；`edge` 500 | 锁定 `nodejs` |
| V2 | 纯规则+JSON×20 `<1ms`；`planTurn` 含一次 DB 读 21/23/18ms 墙钟 | CPU 10ms 预算充裕 |
| V3 | `new PostgresSaver(每请求 Hyperdrive pool)` `ok:true`，总 1077ms，回读 `v=1` | 无需换 adapter |

### 7.2 上线后 E2E 待验

1. 本地 S1~S7 无回归（`pnpm typecheck && pnpm build` + 核心流程冒烟）
2. 线上 `/api/projects` CRUD、请求内 SSE 流式输出、PostgresSaver checkpoint 落库
3. 常驻容器消费 `generation_tasks` → ffmpeg 合成 → Supabase Storage 上传 → `/internal/task-event` 回调（G3）
4. 按 V2 打点复测真实多轮对话的 CPU 峰值，确认 10ms 预算余量

---

## 8. 已知约束

| 约束 | 处置 |
|---|---|
| 单请求 10ms CPU 硬顶 | 请求内 Agent 算一次 invocation；加 CPU 密集逻辑前复测 V2 |
| 客户端断连即中断 Agent | D1 明确接受；任务表写 `status='interrupted'` |
| Supabase 7 天无访问休眠 | GitHub Actions 每 5 天 ping |
| 第二套部署（D2 当前结论） | 1 周观察期评估外部媒体 API 收敛 |
| 每请求新建 DB client / pool | 避免跨请求持有 I/O，代价是 V3 实测约 1.08s 的 setup+put+get 墙钟 |
