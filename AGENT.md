# AGENT.md — VBuddy 项目协作约定

> 给进入本目录的 AI Agent / 接手开发者的**工程操作手册**。目标：任何会话中断或换人接手后，读这一份即可对齐技术约束、架构与开发纪律，不跑偏、不重复决策、不踩已知坑。
> 代码仓根：本目录（`vbuddy/`），下文所有路径均相对仓库根

---

## 1. 项目定位

**VBuddy** 是一个 AI 动画创作工作台：在同一个 Project、一块画布内，把一句话创意逐步转成故事大纲、角色设定、场景、分镜、关键帧图与动画视频；右侧 Agent 对话贯穿全程，支持「对话改画布」与人机协作编辑。

- **核心用户流程（端到端冒烟基准）**：一句话创意 → 故事/角色/场景 → 3 个分镜 → 关键帧图 → 3 秒视频，全程可见流式消息、任务实时状态、资产版本快照与链路 trace，并具备失败重试与幂等能力。
- **判断准则**：任何功能若服务不了上述核心流程与系统可靠性，一律不做。

**项目内文档索引**（全部位于本仓库内，无外部依赖）：
- `README.md` — 快速开始、架构图、核心流程与环境变量
- `docs/ARCHITECTURE.md` — 分层架构、数据模型、关键工程点、目录约定
- `docs/ACCEPTANCE.md` — 一键启动、启动判定、核心流程 S1~S6/S7、完成定义
- `docs/PROGRESS.md` — 决策总表、checkpoint 日志、当前进度、Git 提交纪律
- `docs/adr/0001-cloudflare-deployment-architecture.md` — Cloudflare 线上部署运行时架构决策与三项验证门实测结果
- `docs/DEPLOYMENT_DESIGN.md` — 云端部署落地规格（拓扑、API/SSE 契约、数据库连接与 Checkpointer、异步任务、配置与验证基线）
- `docs/adr/0002-github-actions-batch-worker.md` — 无常驻容器时用 GitHub Actions 定时批处理替代 D2 的降级决策
- `docs/DEPLOYMENT_DESIGN_GITHUB.md` — L2 定时批处理落地规格（batch 入口、workflow 契约、环境变量与操作步骤）

---

## 2. 冻结的技术栈（不可擅自替换）

| 层 | 选型 | 状态 |
|---|---|---|
| 前端 | Next.js App Router + TypeScript + Tailwind | 冻结 |
| 画布 | `@xyflow/react` + 右侧 Agent 对话面板 | 冻结 |
| 业务服务 | Fastify + TypeScript | 冻结（不换 NestJS / Express） |
| Agent | LangGraph (JS) + `PostgresSaver` | 冻结 |
| 数据库 / 访问层 | PostgreSQL + 原生 `pg` + SQL migrations | 冻结（不换 Prisma / SQLite / ORM） |
| 实时 / 队列 | SSE + PG `SKIP LOCKED` Worker | 冻结（不换 WS / BullMQ+Redis） |
| 模型层 | Provider Registry + Mock Provider（免 key 可跑） | 冻结 |
| 可观测 | 自研 `trace_spans` 表 | 冻结 |
| 工程规范 | OpenSpec 风格 `specs/` | 冻结 |
| 运行环境 | Docker Compose（PG + API + Worker） | 冻结 |

---

## 3. 范围边界（明确不做，勿自作主张添加）

- 可观测保持自研 `trace_spans`；不引入 Langfuse、不做评测集 / Prompt 优化服务
- 模型层以 Provider 抽象 + Mock 实现为主，不接入多家真实模型、不做 credits 计费
- 不做用户注册登录 / 多租户 / 权限；单机演示用单一 `demo_user_id` 贯穿
- 不做视频时间线剪辑 / 音频配乐 / 字幕；不做多语言 i18n / Envoy / K8s
- 不做假异步（`setTimeout` 模拟任务）、不写死图片 URL、不靠手动插 SQL 完成流程

---

## 4. 核心用户流程（S1~S6 冒烟基准）

测试数据创意：「一只小红豆在清晨的街道上奔跑，最后跳进一杯冒着热气的咖啡里。」

| 步 | 动作 | 通过标志 |
|---|---|---|
| S1 | 对话发创意 | SSE 流式 + `draft_story`/`create_character`/`create_scene` 工具调用 + 画布出节点 |
| S2 | 对话「拆成 3 个分镜」 | `assets(kind=storyboard)` 3 行 + `canvas_json` 更新 |
| S3 | 对话「第 2 个分镜改俯拍」 | 同 node_id 出 `version=2`，旧版本可查，`canvas.patch` 推送 |
| S4 | 第 1 分镜「生成关键帧」 | `generation_tasks` 状态机完整 + 图片文件落盘 + 画布显示 |
| S5 | 关键帧「生成 3 秒视频」 | `generation_tasks(type=video)` succeeded + MP4 可播放 |
| S6 | 全程观察 | 任务进度实时刷新；`trace_spans` 同 trace_id 串起全链路 |

S7（可靠性）：失败重试 / 幂等键 / 崩溃恢复。详细启动命令与验收证据见 `docs/ACCEPTANCE.md`。

---

## 5. 环境硬限制（本机已验证，别重复踩坑）

| 坑 | 处置 |
|---|---|
| **pnpm install 无法在 CLI 内完成** | 文件系统代理拦截工作区外符号链接；**必须由用户在自己终端执行**，AI 只给命令，不要反复重试，也不要试图用 `dangerouslyDisableSandbox` 绕过 |
| pnpm 不在默认 PATH | 命令前加 `export PATH="/Users/chenKS/.nvm/versions/node/v22.14.0/bin:$PATH"`；检测工具用登录 shell `zsh -lic '...'` |
| 批量删除守卫（>50 文件） | 构建前清空 `dist` 若被拦，先 `mv dist /tmp/xxx-backup` 再构建，勿改构建脚本 |
| 本机环境 | Node v22.23.4 / pnpm 10.28.1 / Docker 28.0.1 + Compose v2.33.1；**无本机 psql**，PG 用 Docker |
| 长任务后台执行 | 下载/构建用 `run_in_background`，即时响应优先，不阻塞对话 |

---

## 6. 开发纪律（每步必守）

1. **增量推进**：一次只做一个原子功能点 → 验证 → 汇报，不堆积未验证代码。
2. **验证前置**：`pnpm typecheck && pnpm build` 通过，且对应核心流程步骤可跑，才算完成。
3. **及时 commit**：一个可独立验证的功能点 = 一个 commit（Conventional Commits + `[C编号]`），**严禁攒成一坨**；每 checkpoint 完成打 tag（`c5-p0`…`c9-p4`）。详见 `docs/PROGRESS.md` §6。
4. **更新 checkpoint**：每完成里程碑，在 `docs/PROGRESS.md` §2 顶部追加一条（append-only），同步 §3 当前状态与 §4 进度表；受阻如实记录，不隐瞒、不盲试。
5. **代码自检**：import 齐全、命名清晰、无硬编码密钥、边界条件处理、用户输入转义、DB 参数绑定。

---

## 7. 当前进度

以 `docs/PROGRESS.md` 为准（当前 checkpoint、待确认范围项、下一步）。本文件只放长期不变的工程协作约定。
