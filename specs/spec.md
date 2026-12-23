# Spec: VBuddy AI 动画创作工作台

> OpenSpec 风格规格：明确需求与验收标准，作为开发契约。

## 目标

在单个 Project、单块画布内，支持从一句话创意逐步生成故事、角色、场景、分镜、关键帧图与动画视频；右侧 Agent 对话贯穿全程，支持「对话改画布」；生成任务异步可靠执行，全链路可观测。

## 核心能力

### CAP-1 项目管理
- 创建 / 读取 / 更新 / 删除 Project
- Project 持有 `canvas_json` 与 `art_style`，单 Project 承载全流程

### CAP-2 Agent 对话与工具调用
- SSE 流式输出 token、tool_call、canvas.patch、task.status、error
- 工具集：`draft_story`、`create_character`、`create_scene`、`create_storyboard`、`generate_image`、`generate_video`
- 上下文压缩摘要存于 `sessions.context_summary`
- Agent 状态经 `PostgresSaver` 持久化，支持中断恢复

### CAP-3 画布与资产版本
- 5 类业务节点（Story / Character / Scene / Storyboard / Video）+ 关键帧资产
- Agent 修改节点时写入新的 `assets` 版本快照（`version` 递增），旧版本可查
- 画布通过 `canvas.patch` 事件增量更新

### CAP-4 多模态生成与异步任务
- Provider Registry 统一 `image` / `video` 接口，默认 Mock Provider 免 key 可跑
- 任务入队与业务写在同事务完成；Worker 用 `FOR UPDATE SKIP LOCKED` 抢占
- 幂等键 `idempotency_key`、指数退避重试、`heartbeat_at` 超时回收、死信

### CAP-5 可观测
- 每次请求生成 `trace_id`，贯穿 API → Agent → Tool → Task → Provider
- `trace_spans` 记录父子关系、输入输出、耗时与状态

## 验收标准（可执行）

见 `docs/ACCEPTANCE.md`：一键启动 + S1~S6 + S7（可靠性纳入必过）+ DoD。

## 范围边界

见 `AGENT.md` §3。
