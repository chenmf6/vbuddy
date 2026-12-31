# ADR-001：Cloudflare 线上部署运行时架构

| 字段 | 值 |
|---|---|
| 状态 | **Accepted**（2026-12-29，三项验证门 V1/V2/V3 全部通过） |
| 日期 | 2026-12-29 |
| 决策范围 | 云端演示版本的 Serverless 运行时、流式通道、数据库接入与异步任务边界 |
| 关联文档 | `../AGENT.md`（冻结栈）、`../ARCHITECTURE.md` §5、`../PROGRESS.md` |
| 技术栈基线 | Next.js App Router + TypeScript + Tailwind 4 + `@xyflow/react` + Supabase + Cloudflare Workers（OpenNext） |

---

## 一、Context

本地开发版本依赖三项在 Serverless 环境不成立的前提：**常驻 Node 进程、进程内共享内存、`void` fire-and-forget**。部署到 Cloudflare Workers 后暴露三处缺口：

| # | 缺口 | 表现 | 根因 |
|---|---|---|---|
| G1 | `chat` 返回 200 但 Agent 不执行 | 状态码正常，前端等不到任何 Agent 产出 | 响应返回后 isolate 被冻结，未 `await` 的 Promise 丢弃 |
| G2 | SSE 跨 isolate 不通 | 连接可建立，后续消息收不到；刷新或多实例下静默失效 | 模块级 `subscribers` Map 仅在同 isolate 内有效 |
| G3 | `/generate` 任务无人消费 | 任务写入后长期停在 `pending`，前端卡在加载态 | 常驻 Node Worker 无法部署到 Workers；`execFile(ffmpeg)` + `tmpdir()` 在 Workers 无子进程、无文件系统 |

**负载特征**：低基础负载、突发事件，耗时主要在外部生成等待（I/O）而非本地持续计算。架构方向定为 **Serverless-first + 请求内流式 + 持久化状态 + 外置重活**，而非把完整创作流程塞进单段后台 Promise。

**平台配额基线（2026-12 官方文档核实）**：

| 产品 | 免费档关键限制 |
|---|---|
| Workers | 100k 请求/天；**CPU 10ms/请求**（仅计活跃处理，网络 / DB 等待不计）；50 子请求 |
| Durable Objects | `Number of Objects: Unlimited`；100 class/账号、5GB 存储、100k 请求/天、13,000 GB-s/天；**仅 SQLite 存储后端可用** |
| Queues | **10,000 ops/天**（1 条消息 ≈ write+read+delete 3 ops，每次重试再加 1 read）；保留期锁死 24h 不可配 |
| Workflows | **3,000 steps/天**；`Compute time per step = 10 ms`（Free）；等待 I/O 的墙钟时间不计 CPU |
| Containers | **无免费额度**，按 CPU-second + memory-GB-second 计费 |

**核心耦合判断**：若 Agent 在其触发的 HTTP 请求生命周期内执行完毕并直接写回同一条流，G1（被回收）与 G2（跨 isolate 订阅）同时消失——不存在脱离请求的后台任务，也不需要跨 isolate 广播的订阅表。

---

## 二、Decision

### D1｜G1 + G2：请求内 `nodejs` SSE 为主，`waitUntil` 收尾，Realtime 兜底

`/api/chat` 不返回 200 后另起后台任务，而是返回 `ReadableStream`；Agent 在该请求生命周期内执行，逐块推送 token 与状态事件，结束后关闭流。Route Handler 固定 `export const runtime = "nodejs"`。

- 不引入模块级 `subscribers` Map，G2 从设计上消失
- 不依赖 fire-and-forget，G1 从设计上消失
- 流关闭后才需要落库的收尾写操作用 `ctx.waitUntil()` 承接
- 需要「刷新页面后仍看到在跑的任务」时，用 **Supabase Realtime 订阅任务表变更**兜底，而非重建内存订阅表

**代价（明确接受）**：客户端断连 = Agent 中断，需在任务表写 `status='interrupted'` 便于复现。

### D2｜G3：外置常驻 Worker 容器，设 1 周改造观察期

Workers 无子进程、无 `tmpdir()`，ffmpeg 合成必须在常驻宿主执行，与 D1 无关。

- **选型**：Fly.io / Railway 免费档运行常驻 Node Worker，**复用现有 `processOne()` 函数体，仅替换触发方式**（本地：轮询脚本；线上：消费 Supabase `generation_tasks`）。业务实现不分叉，分叉面收敛到「怎么触发」
- **产物回写**：上传 Supabase Storage public bucket `vbuddy-assets`，回调 `/internal/task-event` 触发 SSE 广播
- **观察期任务**：评估外部媒体生成 API 替换 ffmpeg 的成本与可控性；若可行，D2 从「外置容器」收敛为「纯 Cloudflare + 外部 API」，消除第二套部署
- **Cloudflare 侧异步能力**：暂不引入 Workflows / Queues，减少平台概念；待需要多步骤可恢复编排时再上 Workflows，按 `3,000 steps/天 ÷ 5~6 step/任务 ≈ 500 任务/天` 规划

### D3｜数据库与 Checkpointer：每请求 Hyperdrive 连接，不换 adapter

- **数据库连接**（`apps/server/src/db.ts`）：Cloudflare Workers 禁止跨请求持有 I/O，**不得全局复用 `pg.Pool`**。`cfHyperdriveUrl()` 在调用时从 `globalThis[Symbol.for("__cloudflare-context__")].env.HYPERDRIVE.connectionString` 读取（兼容 `globalThis.HYPERDRIVE`；模块顶层恒为 undefined）；命中 Hyperdrive 时每请求 `new pg.Client({ connectionString })` → `connect()` → 执行 → `finally end()`，由 Hyperdrive 底层维护连接池。本地 Fastify / 常驻容器继续用全局 `pool`
- **Checkpointer**（V3 结论）：`new PostgresSaver(每请求 Hyperdrive pg.Pool)` 可直接工作，**无需引入 driver adapter、无需降级到 MemorySaver 或 DO SQLite**。抽出 `getCheckpointer()` 按请求注入 pool 并在请求结束时 `end()`；仍使用冻结栈 `LangGraph + PostgresSaver + 原生 pg`
- Session Pooler 端口 5432（禁用 Transaction Pooler 6543）；Supabase 已内置 RLS，迁移 SQL 不得对 `storage.objects` 执行 `alter table`

### D4｜分支策略：保留 `main`，用 tag 锚定本地演示

`main` 已是 C10 线上版本（tag `c10-cloud`），回退需强推 + 改构建绑定，风险纯负收益。沿用方式 1：`c9-p4` tag 作为本地演示还原锚点，云端架构演进在 `dev-cloud-arch` 分支推进。

### 目标架构

```
浏览器 (Next.js + Tailwind 4 + @xyflow/react)
  ├─ 静态资源 ───────────► Cloudflare Pages / Workers 静态层
  ├─ POST /api/chat ─────► Cloudflare Workers [runtime=nodejs，请求内 SSE 跑完 Agent]
  │                           ├─ 每请求 Hyperdrive Client → Supabase Session Pooler 5432
  │                           ├─ 每请求 Hyperdrive Pool  → PostgresSaver checkpoints
  │                           └─ 收尾写操作 → ctx.waitUntil
  ├─ POST /api/generate ──► 建 task + status=pending → 返回 202 + taskId
  └─ 进度 ────────────────► Supabase Realtime 订阅 task 表变更（兜底）
                              ▲
常驻 Node Worker 容器 ────────┘ 消费 pending → ffmpeg 合成 → 上传 Storage → /internal/task-event
```

---

## 三、验证门实测结果（2026-12-29，独立探针 Worker）

三项验证门均通过，状态由 Proposed 转 Accepted。以下为实测数字，探针代码仅存在于 `dev-cloud-arch`，不进入生产业务链路。

| 门 | 验证内容 | 实测结果 | 判定 |
|---|---|---|---|
| **V1** | OpenNext 下 `ReadableStream` 是否被缓冲；runtime 差异 | `nodejs`：200 `application/x-ndjson`，8 块，首块 447ms、块间 `19/82/49/50/63/87/50 ms`（跨度 400ms），总 887ms，`buffered:false`；`edge`：500 `Internal Server Error` | ✅ 锁定 `nodejs`，真流式 |
| **V2** | 请求内 Agent 活跃 CPU 峰值是否压得住 10ms | 纯规则 + 20× JSON 序列化 `0/0/0 ms`（<1ms）；`planTurn` 含一次 DB 读 `21/23/18 ms` 墙钟（I/O 不计 CPU） | ✅ 无需退化为异步混合 |
| **V3** | `PostgresSaver` 能否接受每请求 Hyperdrive pool | `ok:true`，`setup` 549ms / `put` 261ms / `get` 267ms / 总 1077ms，写后读回 checkpoint `v=1`；`hyperdrive.inRequest=true`，host `…workers.alt:5432` | ✅ 无需换 adapter |

V3 结果证伪了「必须切换 Hyperdrive driver adapter」的先前假设，D3 据此定稿。

---

## 四、Alternatives Considered

| 方案 | 针对 | 否决理由 |
|---|---|---|
| 纯 `waitUntil`（旧「方案 A」） | G1 | 解决 G1 但遗留 G2；且受单请求 10ms CPU 累积限制；仅保留为收尾写操作手段 |
| Durable Objects 承载 SSE 订阅中心 | G2 | 免费档仅 SQLite 后端可用，KV 式 `get/put` 需重写；引入额外状态机与预算，性价比不足 |
| Supabase Realtime 全量替代 SSE | G2 | 保留为兜底；token 级流式输出走 Realtime 粒度不合适 |
| 纯 Cloudflare（Pages + Workers + D1 + R2） | 全局 | D1 是 SQLite 非 PostgreSQL，与现有 Schema 不兼容；无内置 Auth |
| Vercel + Supabase | 全局 | Next.js 零配置但免费版限制商用，且不覆盖本项目的 Serverless 适配问题 |
| 纯静态导出 + 后端全搬外部容器 | 全局 | 改动面过大，D1 建立的流式能力作废，仍需自扛后端额度与冷启动 |
| Cloudflare Containers 承载 ffmpeg | G3 | **无免费额度**，按 CPU-second + memory-GB-second 计费，不符合零成本约束 |
| MemorySaver / DO SQLite 替代 PostgresSaver | D3 | V3 已证明原生 `PostgresSaver` 可直接注入每请求 Hyperdrive pool，无需降级 |

---

## 五、Consequences

### 正面

1. 业务层无分叉：React 组件、Agent 编排、数据库 Schema 本地与线上共享；分叉仅剩「触发方式」与「连接获取方式」，由 `db.ts` / `handlers.ts` 适配层收敛
2. G1、G2 从架构上消除，而非用机制对抗平台限制
3. Workers 天然无状态 → 多实例、水平扩展、优雅重启无额外设计
4. 对齐可靠性要求：异步任务、状态跟踪、失败重试、幂等、多实例部署、可观测、异常恢复与数据一致性

### 负面（需长期承担）

1. **单请求 10ms CPU 是硬顶**：请求内 SSE 意味着整个 Agent 生命周期算一次 invocation，活跃 CPU 累加进同一 10ms 池。当前纯规则 planner 实测 <1ms，但加入上下文压缩、大 JSON 处理前必须复测 V2
2. **引入第二家云与第二套部署**（D2 当前结论），靠 1 周观察期的外部媒体 API 方案收敛
3. **Supabase 免费档 7 天无访问自动休眠**：需配定时 ping（如每 5 天访问一次 API）
4. **客户端断连即中断 Agent**（D1 明确接受）
5. **每请求新建 DB client / pool**：省去跨请求 I/O 风险，代价是 V3 实测约 1.08s 的 setup+put+get 墙钟；如后续启用 Queues，须按 24h 保留期与重试余量规划（安全容量约 1,500–2,000 条/天）

---

## 六、编号与术语约定

废弃早期的字母编号（不同讨论中 A/B/C 指向冲突），统一使用：

- 缺口：`G1 / G2 / G3`　决策：`D1 / D2 / D3 / D4`　备选：以方案全名引用　验证门：`V1 / V2 / V3`

| 术语 | 含义 |
|---|---|
| isolate | Workers 的请求隔离沙箱，模块级状态不跨 isolate，响应后可能被冻结 |
| CPU 时间 | 仅活跃处理时间；等待 LLM / DB / 网络的墙钟时间不计 |
| invocation | 一次函数调用；Workers 按请求计，Workflows 按 step 计 |
| fire-and-forget | 不 `await` 直接丢弃 Promise，Serverless 下不可用 |
| Hyperdrive | Cloudflare 的连接池与查询加速层，连接串在请求上下文的 env binding 中提供 |

---

## 七、实施清单

1. [已落地 D1] 将 `runAgent` 从 `void` 改为请求内 SSE 逐段推送；[待实施] 三处 Runtime 分叉点（`schedule` / `publish` / `subscribe`）抽 `Runtime` 接口，本地与 Cloudflare 各一份实现
2. [已落地 D3] `getCheckpointer()` 按请求注入 Hyperdrive `pg.Pool`，请求结束 `end()`
3. [已落地 D2 代码与编排，线上待部署] 常驻 Node Worker 容器消费 `generation_tasks`，产物上传 Supabase Storage 并回调 `${API_BASE}/internal/task-event`（`API_BASE` 须带 `/api`）；跨 isolate 的任务终态以 `Workbench` 轮询 `/projects/:id/tasks` 兜底，Supabase Realtime 作为可选升级
4. [已落地] `.github/workflows/keep-awake.yml`：GitHub Actions 每 5 天调用 `${VBUDDY_API_BASE:-线上域名}/api/health`（经 Hyperdrive `SELECT 1` 激活 Supabase），并支持手动触发
5. [待实施] 上线后按 V2 打点复测真实对话轮次的 CPU 峰值，确认 10ms 预算余量
