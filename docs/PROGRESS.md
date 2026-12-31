# 进度与提交纪律

> 从项目记录中提纯的工程内容：决策总表、append-only checkpoint 日志、Git 提交纪律。
> 这是本项目的**单一进度锚点**，动态状态以此文件为准。

---

## 1. 决策总表

| 决策项 | 结论 |
|---|---|
| 项目范围 | 全链路 MVP（P0→P3 完整闭环） |
| 前端栈 | Next.js App Router + TS + Tailwind |
| 画布 | `@xyflow/react` + 右侧 Agent 对话面板 |
| 业务服务 | Fastify + TS（不换 NestJS / Express） |
| Agent | LangGraph (JS) + PostgresSaver |
| 数据库 / 访问层 | PostgreSQL + 原生 `pg` + SQL migrations（不换 Prisma / SQLite / ORM） |
| 实时 / 队列 | SSE + PG `SKIP LOCKED` Worker（不换 WS / BullMQ+Redis） |
| 模型层 | Provider Registry + Mock Provider（免 key 可跑） |
| 可观测 | 自研 `trace_spans`；不做 Langfuse、不做评测集 / Prompt 优化 |
| 工程规范 | OpenSpec 风格 `specs/` |
| 运行环境 | Docker Compose（PG + API + Worker）；云端为 Supabase + Cloudflare Workers + 常驻 Node Worker |
| 产物存储 | 可插拔：`local` 文件卷 / `supabase` public Storage bucket（publishable key + RLS） |
| API 入口 | 传输无关 `handlers.ts` 内核；Fastify(本地) 与 Next Route Handlers(CF Workers) 共用 |
| 画布深度 | 先做 5 类节点 + 对话改画布；批量生成 / 版本快照对比后续扩展 |
| S7 可靠性验收 | 纳入必过（失败重试 / 幂等 / 崩溃恢复） |
| 云端架构 ADR | `docs/adr/0001-cloudflare-deployment-architecture.md` Accepted：请求内 `nodejs` SSE + 每请求 Hyperdrive 连接 / PostgresSaver + 外置常驻 Worker 容器 |
| 云端落地设计 | `docs/DEPLOYMENT_DESIGN.md` + `docs/ARCHITECTURE.md` §5：区分 C10 已落地与 ADR §7 待实施项 |
| 无常驻容器降级（L2） | `dev-cloud-github` 分支：`docs/adr/0002-github-actions-batch-worker.md`(Proposed) + `docs/DEPLOYMENT_DESIGN_GITHUB.md`；`batch.ts` + `worker-batch.yml` 每 10 分钟消费 `generation_tasks`，复用 `processOne()`，免绑卡零成本 |

---

## 2. Checkpoint 日志（append-only）

### C10 · 2026-12-28 14:30 · 云端部署形态（Supabase + Cloudflare Workers）
- **状态**：✅ 代码就绪（Local 编译与 Next 传输层冒烟通过；线上联调需用户 Supabase / Cloudflare 账号）
- **产出**：抽出传输无关 `apps/server/src/handlers.ts` 内核，Fastify 与 `apps/web/app/api/[...path]/route.ts` 共用；`events.ts` 抽象 `SseSink`，新增 Web `ReadableStream` 适配；移除 Next `/api` rewrite；`db.ts` 支持 Hyperdrive/DATABASE_URL、托管 PG 自动 SSL 与连接池收敛；Worker `storage.ts` 可插拔本地卷 / Supabase Storage（零新依赖，publishable key + RLS），ffmpeg 产物落临时文件后上传；新增 `apps/web/wrangler.jsonc`、`open-next.config.ts`、`public/_headers`、`.nvmrc`、`apps/worker/Dockerfile`、`docker-compose.worker.yml`、`db/supabase/001_storage.sql`、`scripts/deploy-cloud.sh`、`.env.cloud.example`；README 增云端部署章节
- **验证**：`pnpm typecheck && pnpm build` 全绿；独立端口 3011 Next 传输冒烟通过（404/400/405 分发、SSE `text/event-stream` + `: connected`）；`deploy-cloud.sh` 校验 Hyperdrive 占位；本地 Docker PG 当时未运行，S1~S7 线上 E2E 待服务启动后复验
- **commit**：`36f810b`（内核+DB）/ `8899e78`（Worker 存储）/ 部署配置提交；checkpoint tag `c10-cloud`
- **遗留**：用户需在自身终端 `pnpm install`（补 `@opennextjs/cloudflare` / `wrangler`）、填 Hyperdrive ID 与 Supabase 变量、启动常驻 Worker 宿主后完成线上验收

### C9 · 2026-12-24 16:52 · P4 门面与一键环境
- **状态**：✅ 完成
- **产出**：`README.md`（快速开始、Mermaid 架构图、数据模型、S1~S7 流程、环境变量、工程边界）；`.devcontainer/`（Codespaces / DevContainer 一键环境：`devcontainer.json` + `docker-compose.yml` + `post-create.sh` + `start-dev.sh`）；Next.js `/api/*` 同源代理（`next.config.ts` rewrites + `.env.example` 增 `API_INTERNAL`，`NEXT_PUBLIC_API_BASE` 默认 `/api`）；校准 `AGENT.md` / `docs/ARCHITECTURE.md` / `docs/PROGRESS.md` 与真实实现一致（原生 `pg` + SQL migrations、7 业务表 + 4 checkpoint 表、Worker 独立目录），并提纯历史文档措辞
- **验证**：`pnpm typecheck` 全绿；`curl http://127.0.0.1:3000/api/health` 返回 `{"status":"ok","db":"up"}`（同源代理生效）；`devcontainer.json` JSON 校验通过；项目内文档扫描无仓库外无关信息残留
- **commit**：`232f895`（DevContainer + 同源代理）/ `3eb9087`（README + 文档校准）+ 文档提纯提交；checkpoint tag `c9-p4`

### C8 · 2026-12-24 16:32 · P3 稳定性与可观测
- **状态**：✅ 完成
- **产出**：Worker 租约心跳续约（`startHeartbeat`，可配 `WORKER_HEARTBEAT_MS`）+ 可配租约 TTL（`WORKER_LEASE_TTL_SECONDS`）+ 僵死任务 `recovered` 事件 + `task.*` span；Agent 侧 parent 关联的 `agent.turn` / `agent.plan` / `tool.*` span 树；Web 链路追踪抽屉（`TracePanel`）+ 任务卡片耗时显示；Mock Provider 延时开关 `MOCK_PROVIDER_DELAY_MS`；隔离验收脚本 `scripts/smoke-p3.mjs`（独立库 `vbuddy_p3test` + 端口 4011）
- **验证**：`pnpm typecheck && pnpm build` 全绿；`node scripts/smoke-p3.mjs` 全过——S6 同 trace_id 5 spans（root+plan+3 tool，均带 latency_ms 与 parent_id）；S7a `attempt=2` / `backoff=2s` / `pending→running→retry_scheduled→running→succeeded`；S7c SIGKILL 假死 Worker 后 `recovered` 事件 + 自动重跑成功；并发 3 Worker × 18 任务全成功、18 assets、0 重复抢占
- **commit**：`ed19160` / `1a781db` / `43fd72d` / `4f6f50e`
- **遗留**：主服务需重启 `scripts/run.sh` 以加载新 dist 与前端 trace 面板；下一步 C9 / P4 交付包装

### C7a · 2026-12-24 16:22 · 浏览器 SSE CORS 修复
- **状态**：✅ 完成
- **根因**：`/projects/:id/events` 用 `reply.raw` 直写响应头，绕过 `@fastify/cors`（`origin: true`），缺 `Access-Control-Allow-Origin`，浏览器 EventSource 被拦截，页面显示「SSE 未连接」；`/chat` 异步执行后依赖 SSE 推送结果，故表现为「输入对话无输出」
- **产出**：`events.ts` `subscribe()` 增 `origin` 参数回显 Origin + `Vary: Origin`；`routes.ts` 传入 `req.headers.origin`；顺带提交 Next.js `next dev` 生成/改写的 `next-env.d.ts` 与 `apps/web/AGENTS.md`
- **验证**：`pnpm --filter @vbuddy/server typecheck && build` 全绿；`curl -i -H 'Origin: http://localhost:3000' .../events` 返回 `Access-Control-Allow-Origin: http://localhost:3000`；CDP 复测页面徽章「SSE 已连接」、console 0 error、发送「拆成 3 个分镜」即时收到 Agent 回复 + 工具调用 + 任务卡片、资产树 8 项（含关键帧/视频已生成）
- **commit**：`9d452c7`（CORS 修复）/ `cf51d73`（Next 生成文件）
- **遗留**：无；下一步 C8 / P3

### C7 · 2026-12-24 16:01 · P2 画布与生成
- **状态**：✅ 完成
- **产出**：Next.js 16 App Router 三栏工作台（左资产树 / 中 React Flow v12 5 类节点 / 右 Agent 对话 + 任务卡片 + SSE 增量）；API 任务入队（幂等键 + 事务）、任务事件查询、文件卷读取（防路径穿越）、Worker→SSE 广播回调；独立 Worker（`FOR UPDATE SKIP LOCKED` + 心跳超时回收 + 指数退避重试）、Mock Image（SVG 落盘）/ Mock Video（ffmpeg 合成 3s MP4）Provider；`scripts/dev.mjs` 与外层 `scripts/run.sh`
- **验证**：`pnpm typecheck && pnpm build` 全绿（含 Next 生产构建）；S1→S2→S4→S5→S7b 端到端冒烟全部通过——S4 SVG 1151B `image/svg+xml`、S5 MP4 281301B `video/mp4`（文件头 `ftyp`）、每任务 3 条状态事件 `pending→running→succeeded`、幂等命中返回同一 task、画布 8 节点 5 连线、`assets` 8 行、`trace_spans` 2 条
- **修复**：`queue.ts` TS5076 括号；`@xyflow/react` v13 类型声明与导出不一致 → 回退 v12.12.1（与参考项目同版）；`CanvasNodeData` 补索引签名并在 `typecheck` 前先 build `@vbuddy/shared`；`pnpm 10` 忽略 `@ffmpeg-installer/darwin-x64` 构建脚本属无害提示（二进制随包发布且带 libx264）
- **commit / tag**：`13606cb` / `09d4680` / `e722245` / `57d9cbc`（+ docs），tag `c7-p2`
- **遗留**：API/Worker/Web 由本机 `scripts/run.sh` 前台启动（未并入 compose）；下一步 C8 / P3 补 S6 trace 面板与 S7a/S7c 稳定性验证

### C6 · 2026-12-23 21:30 · P1 Agent 主链路
- **状态**：✅ 完成
- **产出**：Fastify REST（projects/sessions/messages/assets/traces）、SSE Hub、LangGraph `StateGraph`（plan→tool_call→summarize→respond）+ PostgresSaver、5 个创作工具与离线规划器、`commitNodeAsset` 事务写资产版本 + 画布
- **验证**：`pnpm typecheck && pnpm build` 全绿；API 冒烟 S1~S3 通过——S1 出 13 token + 3 类工具与画布节点，S2 出 3 个 storyboard 节点与顺序连线，S3 生成 `shot-2 v2` 快照；`messages` 6 行（3 行含 tool_calls）、`trace_spans` 每轮 1 条带 latency；PostgresSaver 自动建 4 张 checkpoint 表（共 12 张表）
- **修复**：`db.ts` 的 `noUncheckedIndexedAccess` 索引、`toolCalls` 类型、`/traces` JOIN 重复行；`start.sh` 拆分 `pnpm typecheck`/`pnpm build` 规避 `&&` 短路导致 errexit 失效
- **commit / tag**：`112e1f3` / `3bcb8cf` / `aba7d84` / `56e6dec` / `e72dbd5`，tag `c6-p1`
- **遗留**：P1 阶段 API 由本地命令启动（未并入 compose）；下一步 C7 / P2 接 Next.js 画布与异步任务 Worker

### C5b · 2026-12-23 21:18 · P0 终端验证通过
- **状态**：✅ 完成
- **验证**：`meitu/scripts/start.sh` 一键跑通（日志 `meitu/logs/start.log`）；`pnpm install` OK；PG `healthy` 且第 1 次检查即就绪；`pnpm db:migrate` → `apply 001_init.sql` / `done: 1 applied, 0 skipped`；`pnpm typecheck && pnpm build` 全绿；`\dt` 列出 8 张表（7 业务表 + `schema_migrations`）
- **修复**：首次启动 initdb 触发重启导致 `read ECONNRESET`，已在启动脚本加 healthy + `pg_isready` 就绪等待
- **遗留**：无，进入 C6 / P1

### C5a · 2026-12-23 21:10 · 路径相对化（外层目录改名适配）
- **状态**：✅ 完成
- **产出**：`AGENT.md`、`docs/ACCEPTANCE.md` 去掉硬编码绝对路径，改为仓库根相对表述；配套启动脚本的 `cd` 路径同步到新目录名
- **验证**：全工作区 `*.md` 扫描无旧路径残留
- **commit**：见下方 git log 的 `chore: make paths repo-relative [C5]`

### C5 · 2026-12-23 21:05 · P0 规格与底座（代码就绪，待终端验证）
- **状态**：⚠️ 代码完成，运行环境待验证
- **产出**：monorepo 骨架、`.env.example`、`docker-compose.yml`、`db/migrations/001_init.sql` + `scripts/migrate.mjs`、`packages/shared` 共享类型、`apps/*` 占位、`specs/`（spec/design/tasks）
- **验证**：`node --check scripts/migrate.mjs` 通过；`docker compose config --quiet` 通过；git 4 个原子 commit + tag `c5-p0`
- **commit / tag**：`922a05f` / `2fba1e8` / `f1c688b` / `d6659af`，tag `c5-p0`
- **遗留**：本环境 Docker daemon 未运行、pnpm install 需用户终端执行；待用户在终端完成「一键启动 + 迁移」验收（见 `ACCEPTANCE.md` §1）后转 ✅

### C4 · 2026-12-23 20:58 · 项目文档自包含
- **状态**：✅ 完成
- **产出**：`AGENT.md` + `docs/ARCHITECTURE.md`、`docs/ACCEPTANCE.md`、`docs/PROGRESS.md`；项目内文档不再引用外部文件
- **验证**：AGENT.md 文档索引仅含 `docs/` 内文件
- **遗留**：2 项待确认范围项（见 §3），确认后进入 P0

### C3 · 2026-12-23 19:47 · 演示环境与范围收敛
- **状态**：✅ 完成
- **产出**：确定以 Codespaces / DevContainer 一键复现环境为主、云端全栈部署为可选增强；核心范围冻结在 S1~S6

### C2 · 2026-12-23 19:39 · 验收标准
- **状态**：✅ 完成
- **产出**：一键启动判定、核心流程 S1~S6、S7 可靠性、DoD、反目标

### C1 · 2026-12-23 19:21~19:30 · 技术选型定稿
- **状态**：✅ 完成
- **产出**：冻结技术栈与范围边界；前端由 Vite 改为 Next.js App Router

### C0 · 2026-12-23 19:01 · 启动
- **状态**：✅ 完成
- **产出**：项目立项与目标定义

---

## 3. 当前状态与下一步

**当前 checkpoint**：C10 ✅（云端部署形态代码就绪；线上联调待用户账号与服务启动）

**已确认**：画布深度=先做 5 类节点+对话改画布（后续扩展批量生成/版本快照对比）；S7=纳入必过；核心用户流程 S1~S6 已认可。

**下一步**：用户终端启动 Docker 后复验本地 S1~S7 无回归；按 `.env.cloud.example` 与 `scripts/deploy-cloud.sh` 填 Supabase / Hyperdrive 完成线上部署与验收。

---

## 4. 后续 Checkpoint 计划（占位）

| 编号 | 阶段 | 完成标志（见 `ACCEPTANCE.md`） | 状态 |
|---|---|---|---|
| C5 | P0 规格与底座 | 一键启动 + `pnpm db:migrate` 通过 | ✅ 完成 |
| C6 | P1 Agent 主链路 | S1/S2/S3 流式 + 工具调用 + checkpoint 落库 | ✅ 完成 |
| C7 | P2 画布与生成 | S4/S5 关键帧与视频自动生成、画布更新 | ✅ 完成 |
| C8 | P3 稳定性与可观测 | S6 trace + S7 重试/幂等/恢复 | ✅ 完成 |
| C9 | P4 门面与一键环境 | README + 架构图 + DevContainer + 演示脚本 | ✅ 完成 |
| C10 | 云端部署形态 | Supabase + CF Workers + 常驻 Worker 配置与内核合并 | ✅ 代码就绪 |

---

## 5. Checkpoint 更新约定

每完成一个里程碑，**在 §2 顶部追加一条新条目**（最新在上，历史不改），格式：

```markdown
### C{编号} · YYYY-MM-DD HH:MM · {阶段名}
- **状态**：✅ 完成 / ⚠️ 受阻 / 🛑 中止
- **产出**：具体文件 / 功能
- **验证**：实际跑过的命令与结果（不写未验证内容）
- **commit / tag**：对应提交 hash 或 tag（如 `c5-p0`）
- **遗留**：未解决问题或下一步
```

同步更新 §3 当前状态与 §4 进度表。**受阻时如实记录原因与已尝试方案，不隐瞒、不反复盲试。**

---

## 6. Git 提交纪律（增量 commit，禁止攒成一坨）

| 原则 | 说明 |
|---|---|
| 原子粒度 | **一个可独立验证的功能点 = 一个 commit**（typecheck / build / 冒烟通过） |
| 及时提交 | 每做完小功能立即提交，当天工作当天落盘 |
| 阶段打 tag | 一个 checkpoint 内的所有 commit 完成后打轻量 tag（`c5-p0` … `c9-p4`） |
| 验证前置 | commit 前必跑验证；禁提交 `.env` / `node_modules` / `dist` / 生成产物；禁 `--no-verify` |
| 命名 | Conventional Commits + `[C编号]`，如 `feat(api): add project CRUD [C6]` |

### 建议 commit 序列

| Checkpoint | 原子 commit 序列 | tag |
|---|---|---|
| C5 · P0 | ① `chore: init monorepo + .gitignore` → ② `chore: docker compose + PG healthcheck` → ③ `feat(db): schema & migration` → ④ `docs: OpenSpec specs` | `c5-p0` |
| C6 · P1 | ① `feat(api): project/session CRUD` → ② `feat(agent): LangGraph graph + tools` → ③ `feat(realtime): SSE hub` → ④ `feat(db): PostgresSaver checkpointer` | `c6-p1` |
| C7 · P2 | ① `feat(web): Next.js 三栏骨架` → ② `feat(canvas): React Flow 5 类节点` → ③ `feat(worker): SKIP LOCKED 队列 + Mock 生图` → ④ `feat(worker): Mock 生视频 + 状态推送` | `c7-p2` |
| C8 · P3 | ① `feat(worker): 幂等 + 指数退避重试` → ② `feat(worker): 心跳超时回收` → ③ `feat(obs): trace_spans + 面板` | `c8-p3` |
| C9 · P4 | ① `docs: README + 架构图` → ② `chore(devcontainer): Codespaces 配置` → ③ `docs: 演示脚本` | `c9-p4` |
| C10 · Cloud | ① `refactor(cloud): 统一 API 内核 + 环境驱动 DB` → ② `feat(worker): 可插拔存储` → ③ `chore(cloud): wrangler / Dockerfile / 部署脚本` → ④ `docs: README 云端部署 + C10` | `c10-cloud` |

```bash
pnpm typecheck && pnpm build   # 验证通过再提交
git status                     # 确认无 .env / 产物混入
git add <具体文件>
git commit -m "feat(api): add project CRUD [C6]"
git tag -a c5-p0 -m "C5: P0 base ready"
```
