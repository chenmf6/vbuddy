# 云端部署设计｜L2 GitHub Actions 定时批处理

> 本文是 ADR-002 的落地规格，描述「无常驻容器」路线的工程接口与操作步骤。
> ADR-001 的 D1（请求内 SSE）、D3（每请求 Hyperdrive 连接 / Checkpointer）保持不变；本文只覆盖 D2 的替代执行宿主。

---

## 1. 部署拓扑

```
浏览器 (Next.js + @xyflow/react)
  ├─ POST /api/chat ─────► CF Workers [runtime=nodejs，请求内 SSE 跑完 Agent]（ADR-001 D1）
  ├─ POST /api/generate ─► 建 generation_tasks(pending) → 202 + taskId
  └─ 进度 ───────────────► Workbench 每 1.5s 轮询 /projects/:id/tasks（有活动任务时）
                              ▲                         ▲
                              │ 回调 /api/internal/task-event（命中随机 isolate，仅辅助）
                              │
GitHub Actions (ubuntu-latest, */10 * * * *)
  └─ checkout → pnpm install → build worker → batch.ts
       └─ processOne() → claimTask(SKIP LOCKED) → ffmpeg / SVG → Supabase Storage
                                                      ▲
                                          Supabase Session Pooler 5432
```

与 `main` 常驻容器路线的唯一区别：**G3 的执行载体从「常驻进程 500ms 轮询」换成「runner 每 10 分钟跑一轮预算受限批处理」**。两张 `generation_tasks` 表仍是同一张，`SKIP LOCKED` 保证两条路线若同时存在也不会重复消费。

---

## 2. 代码接口

| 文件 | 职责 | 与常驻路线关系 |
|---|---|---|
| `apps/worker/src/batch.ts` | 批处理入口：预算内循环 `processOne()`，队列排空即 `pool.end()` 退出；监听 SIGINT/SIGTERM 优雅停 | 新增；常驻 `index.ts` 不动 |
| `apps/worker/src/queue.ts` | `claimTask` / `completeTask` / `failTask` / `processOne` / `notifyServer` | 完全复用，零改动 |
| `apps/worker/src/providers.ts` | `mockImage`（纯 SVG）、`mockVideo`（`@ffmpeg-installer/ffmpeg` + `tmpdir()`） | 完全复用，零改动 |
| `apps/worker/src/storage.ts` | `STORAGE_BACKEND=supabase` 上传 `vbuddy-assets` public bucket | 完全复用，零改动 |
| `apps/worker/package.json` | 新增 `"batch": "node dist/batch.js"` | 追加 script |

### 2.1 `batch.ts` 预算参数

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `WORKER_BATCH_MAX_MS` | `180000` | 单轮最长墙钟 3 分钟，留足 Actions `timeout-minutes: 6` 余量 |
| `WORKER_BATCH_MAX_TASKS` | `50` | 单轮最多消费任务数 |
| `WORKER_POLL_MS` | `500` | 队列排空后的二次确认间隔 |

退出条件满足任一即止：`stopping`（收到终止信号）/ `processed >= MAX_TASKS` / `耗时 >= MAX_MS` / 二次确认队列仍空。

---

## 3. Workflow 契约

`.github/workflows/worker-batch.yml`：

| 项 | 值 | 理由 |
|---|---|---|
| 触发 | `cron: "*/10 * * * *"` + `workflow_dispatch` | schedule 仅对默认分支生效；开发分支用手动触发验证 |
| `concurrency` | `group: vbuddy-worker-batch`, `cancel-in-progress: false` | 同一时刻只跑一轮，不中断在跑租约 |
| `timeout-minutes` | `6` | 大于 `WORKER_BATCH_MAX_MS`(3min) + install/build 余量 |
| `runs-on` | `ubuntu-latest` | 自带 Node/网络；ffmpeg 由 `@ffmpeg-installer/ffmpeg` 自带，不依赖系统 |
| 缓存 | `actions/setup-node@v4` `cache: pnpm` | 缓解每轮冷启动 install 开销 |

### 3.1 环境变量分类

| 名称 | 存放 | 必填 | 说明 |
|---|---|---|---|
| `DATABASE_URL` | Secrets | ✅ | Supabase Session Pooler **5432**（禁 6543），`PGSSL=1` |
| `SUPABASE_PUBLISHABLE_KEY` | Secrets | ✅ | Storage 上传用 publishable key + RLS |
| `SUPABASE_URL` | Variables | ✅ | `https://<ref>.supabase.co` |
| `VBUDDY_API_BASE` | Variables | 可选 | 回调基址，默认 `https://vbuddy.chenmf61.workers.dev/api`，**必须带 `/api`** |
| `SUPABASE_STORAGE_BUCKET` | Variables | 可选 | 默认 `vbuddy-assets` |
| `VBUDDY_RUNTIME` | workflow 内置 | — | `cloudflare`，跳过 `worker/db.ts` 读取本地 `.env` |
| `STORAGE_BACKEND` | workflow 内置 | — | 固定 `supabase` |

> publishable key 本身可公开，此处放 Secrets 仅为与既有 `.env.cloud.example` 约定一致。

---

## 4. 操作步骤

### 4.1 配置 GitHub 仓库

仓库 `chenmf6/vbuddy` → Settings → Secrets and variables → Actions：

```bash
# Secrets
DATABASE_URL=postgres://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
SUPABASE_PUBLISHABLE_KEY=<supabase-publishable-key>

# Variables（可选，有默认值可不填）
SUPABASE_URL=https://<ref>.supabase.co
VBUDDY_API_BASE=https://vbuddy.chenmf61.workers.dev/api
```

### 4.2 开发分支手动验证

Actions → **Worker Batch (L2)** → Run workflow → 选 `dev-cloud-github` 分支 → 运行。
日志出现 `[batch] started` 与 `[batch] done processed=N` 即一轮完成；到 Supabase `generation_tasks` / `assets` 核对状态流转与产物 URI。

### 4.3 合入主线使定时生效

```bash
git checkout main && git merge --ff-only dev-cloud-github
git -c http.version=HTTP/1.1 push origin main
```
合入后 cron `*/10 * * * *` 自动生效。私有仓库若分钟额度紧张，把 cron 改为 `*/20 * * * *`。

---

## 5. 验证基线

| 项 | 通过标准 |
|---|---|
| TypeScript / 构建 | `pnpm typecheck && pnpm build` 全绿 |
| 本地批处理冒烟 | 本地 PG 有 pending 任务时，`pnpm --filter @vbuddy/worker batch` 消费后 `[batch] done processed>0`，队列排空后正常退出（非死循环） |
| S4 关键帧 | `generation_tasks(type=image)` → `succeeded`，`assets(kind=frame)` 有 Storage public URI |
| S5 3 秒视频 | `generation_tasks(type=video)` → `succeeded`，`assets(kind=video)` 有可播放 MP4 |
| S7 可靠性 | 同 `idempotency_key` 不重复；`MOCK_FAIL_FIRST=1` 指数退避后成功；租约超时僵死任务被回收 |
| 端到端进度 | 前端轮询在下一轮 cron 后显示终态，无需刷新页面 |

---

## 6. 已知约束

1. **分钟级延迟**：cron 高峰排队 5~15 分钟，不承诺准点或 SLA；适合演示与低实时场景
2. **schedule 仅默认分支**：合入 `main` 前只能手动 `workflow_dispatch`
3. **私有仓库分钟额度**：2000 分钟/月，按 10 分钟频率约 260~860 分钟/月，须控频
4. **冷启动 install 开销**：每轮 30~60s，靠 pnpm cache 缓解
5. **与常驻容器共存需谨慎**：两条路线同时启用虽不会重复消费，但会平分任务吞吐；降级启用 L2 时应关闭常驻容器，避免无谓开销
