# ADR-002：GitHub Actions 定时批处理替代常驻 Worker 容器

| 字段 | 值 |
|---|---|
| 状态 | **Proposed**（2026-12-31，`dev-cloud-github` 分支落地，待线上 Secrets 配置后验证转 Accepted） |
| 日期 | 2026-12-31 |
| 决策范围 | ADR-001 D2（G3 异步任务执行宿主）的**零额外云资源替代路线** |
| 关联文档 | `0001-cloudflare-deployment-architecture.md`（D1/D2/D3 保持不变）、`../DEPLOYMENT_DESIGN_GITHUB.md`、`../ARCHITECTURE.md` §5、`../PROGRESS.md` |
| 技术栈基线 | 与 ADR-001 一致；仅替换 `generation_tasks` 的执行宿主 |

---

## 一、Context

ADR-001 的 D2 把 G3（`/generate` 无子进程、无 `tmpdir()`）交给外置常驻 Node Worker 容器（`fly.worker.toml` / `docker-compose.worker.yml`）。但真实落地时存在资源门槛：

| 障碍 | 说明 |
|---|---|
| 免费常驻容器需绑卡 | Fly.io Free 需绑定信用卡；Railway Free 免卡但 0.5GB 常驻贴近 $5/月额度，随时可能超额停机 |
| 第二套部署维护成本 | 需另行管理 secrets、healthcheck、日志轮转与进程保活 |
| 演示场景负载极低 | 黄金路径 S4/S5 一天仅数十个生成任务，99% 时间容器空转 |

同时，代码已具备把「执行宿主」与「消费逻辑」解耦的条件：

- `apps/worker/src/queue.ts` 的 `processOne()` 是**幂等、租约化、无状态**的单任务消费单元（`FOR UPDATE SKIP LOCKED` + 心跳租约 + 指数退避 + 幂等键）
- `apps/worker/src/providers.ts` 中 `mockImage` 仅需 SVG 字符串 + Supabase Storage REST；`mockVideo` 用 `@ffmpeg-installer/ffmpeg`（自带静态二进制，不依赖系统 ffmpeg）+ `tmpdir()` —— GitHub Actions `ubuntu-latest` runner 完全满足
- 前端已有 1.5s 轮询 `/projects/:id/tasks` 兜底，不要求任务在秒级内完成

**核心判断**：G3 缺的不是「常驻进程」，而是「一个能跑 ffmpeg 并有网络出口的 Node 运行时」。GitHub Actions  scheduled runner 恰好以 $0 提供该运行时，代价是任务延迟从 500ms 升到分钟级。

---

## 二、Decision

### D1｜以 GitHub Actions 定时批处理替代常驻容器（D2 的替代路线）

- 新增 `apps/worker/src/batch.ts`：**预算受限、队列排空即退出**的批处理入口，与常驻 `index.ts` 共用 `processOne()`，业务实现零分叉
- 新增 `.github/workflows/worker-batch.yml`：`schedule` 每 10 分钟一轮 + `workflow_dispatch` 手动触发；`concurrency` 组 `vbuddy-worker-batch` 串行化，避免并发 run 重叠；`timeout-minutes: 6`
- 产物回写与回调完全沿用 D2：上传 Supabase Storage `vbuddy-assets`，回调 `${API_BASE}/internal/task-event`；跨 isolate 进度由前端轮询兜底

### D2｜与常驻容器路线共存，而非互斥

两条路线消费同一张 `generation_tasks` 表，`SKIP LOCKED` 天然互斥，不会重复消费：

| 路线 | 分支 / 宿主 | 触发 | 延迟 | 成本 |
|---|---|---|---|---|
| 常驻容器（ADR-001 D2） | `main` + `fly.worker.toml` | 500ms 轮询 | 亚秒级 | 免费档需绑卡 / 贴近额度 |
| 定时批处理（本 ADR） | `dev-cloud-github` + `worker-batch.yml` | cron 每 10 分钟 | 分钟级 | $0，免绑卡 |

### D3｜资源与配额约束（明确接受）

- **cron 延迟**：GitHub Actions `schedule` 高峰排队可达 5~15 分钟，且不保证准点；仅用于低实时性演示，不承诺 SLA
- **默认分支限制**：`schedule` 只对仓库默认分支 `main` 生效；在 `dev-cloud-github` 上只能 `workflow_dispatch` 手动触发，合入 `main` 后定时生效
- **免费分钟额度**：公开仓库不限；私有仓库每月 2000 分钟。每轮约 1~2 分钟 × 6 次/小时 × 24 × 30 ≈ 260~860 分钟/月，私有仓库需视实际 runner 时长下调频率（如 `*/20 * * * *`）
- **每次 install 开销**：runner 无状态，每轮 `pnpm install --frozen-lockfile` + 编译约 30~60s；靠 `setup-node` pnpm cache 缓解

---

## 三、Alternatives Considered

| 方案 | 否决 / 取舍理由 |
|---|---|
| 常驻 Worker 容器（ADR-001 D2） | 延迟最优，但需绑卡 / 贴额度且多一套部署；保留为主线备选，本 ADR 是「无资源」降级 |
| L0 关键帧内联 Workers 请求内 | S4 可行（纯 SVG），但 S5 的 ffmpeg 无法在 Workers 执行，牺牲视频合成 |
| L1 浏览器端合成视频 | 可做到全功能零服务端，但改动前端媒体栈、脱离冻结的 Provider Registry + 任务队列模型 |
| Cloudflare Workers Cron 触发消费 | 同样无法跑 ffmpeg，且免费档 cron 频率不足以驱动 |
| 本机 Mac 常驻 + Cloudflare Tunnel | 依赖个人电脑在线，仅适合演示期间，不可持续 |

---

## 四、Consequences

### 正面

1. **零额外云资源、免绑卡**：只需已有 GitHub 仓库 + Supabase，S4/S5/S7 全链路（真实队列、重试、幂等、崩溃恢复）完整保留
2. **业务实现零分叉**：`processOne()` / `providers.ts` / `storage.ts` 完全复用，仅新增一个入口文件与一份 workflow
3. **天然防休眠**：每 10 分钟的 `claimTask()` 查询经 Session Pooler 直达 Supabase，使数据库持续活跃，与 `keep-awake.yml` 双重保障
4. **可逆**：若日后拿到常驻容器资源，直接切回 `main` 的常驻路线，无需改动任务模型

### 负面（需长期承担）

1. **任务延迟分钟级**：S4/S5 从点击到出图/出片需等下一轮 cron + 高峰排队，不适合实时交互诉求
2. **依赖 GitHub Actions 免费额度与 cron 可用性**：私有仓库需控频；GitHub 不对 schedule 准点性负责
3. **每轮冷启动 install**：无状态 runner 的构建开销大于常驻进程
4. **schedule 生效前提是合入默认分支**：独立开发分支上需手动 `workflow_dispatch` 验证

---

## 五、实施清单

1. [已落地] `apps/worker/src/batch.ts` 预算受限入口 + `package.json` `batch` script
2. [已落地] `.github/workflows/worker-batch.yml`（cron + dispatch + concurrency + env）
3. [待操作] 在 GitHub 仓库配 Secrets：`DATABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`；Variables：`SUPABASE_URL`（`VBUDDY_API_BASE` / `SUPABASE_STORAGE_BUCKET` 可选覆盖）
4. [待验证] 在 `dev-cloud-github` 上 `workflow_dispatch` 手动触发，核对日志 `[batch] done processed=…` 与 Storage 产物
5. [待决策] 验证通过后合入 `main` 使 cron 生效；或保留为无常驻容器时的降级备份
