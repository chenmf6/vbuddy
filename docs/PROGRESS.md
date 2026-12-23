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
| 数据库 / ORM | PostgreSQL + Drizzle（不换 Prisma / SQLite） |
| 实时 / 队列 | SSE + PG `SKIP LOCKED` Worker（不换 WS / BullMQ+Redis） |
| 模型层 | Provider Registry + Mock Provider（免 key 可跑） |
| 可观测 | 自研 `trace_spans`；不做 Langfuse、不做评测集 / Prompt 优化 |
| 工程规范 | OpenSpec 风格 `specs/` |
| 运行环境 | Docker Compose（PG + API + Worker） |
| 画布深度 | 先做 5 类节点 + 对话改画布；批量生成 / 版本快照对比后续扩展 |
| S7 可靠性验收 | 纳入必过（失败重试 / 幂等 / 崩溃恢复） |

---

## 2. Checkpoint 日志（append-only）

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
- **产出**：`AGENT.md`、`docs/ACCEPTANCE.md` 去掉硬编码绝对路径，改为仓库根相对表述；外层求职文档的 `cd` 路径同步到新目录名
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

### C3 · 2026-12-23 19:47 · 交付物与范围收敛
- **状态**：✅ 完成
- **产出**：确定演示以录屏 + Codespaces / DevContainer 为主、云端部署为可选增强；文章选题池保留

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

**当前 checkpoint**：C6 ✅（P1 Agent 主链路已构建并冒烟通过）

**已确认**：画布深度=先做 5 类节点+对话改画布（后续扩展批量生成/版本快照对比）；S7=纳入必过；核心用户流程 S1~S6 已认可。

**下一步**：进入 C7 / P2（Next.js 三栏工作台 + React Flow 5 类节点 + SKIP LOCKED Worker + Mock Image/Video Provider），以 S4/S5 关键帧与视频自动生成、画布更新为完成标志。

---

## 4. 后续 Checkpoint 计划（占位）

| 编号 | 阶段 | 完成标志（见 `ACCEPTANCE.md`） | 状态 |
|---|---|---|---|
| C5 | P0 规格与底座 | 一键启动 + `pnpm db:migrate` 通过 | ✅ 完成 |
| C6 | P1 Agent 主链路 | S1/S2/S3 流式 + 工具调用 + checkpoint 落库 | ✅ 完成 |
| C7 | P2 画布与生成 | S4/S5 关键帧与视频自动生成、画布更新 | ⏳ 未开始 |
| C8 | P3 稳定性与可观测 | S6 trace + S7 重试/幂等/恢复 | ⏳ 未开始 |
| C9 | P4 收尾包装 | 录屏 + README + 演示脚本 | ⏳ 未开始 |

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

```bash
pnpm typecheck && pnpm build   # 验证通过再提交
git status                     # 确认无 .env / 产物混入
git add <具体文件>
git commit -m "feat(api): add project CRUD [C6]"
git tag -a c5-p0 -m "C5: P0 base ready"
```
