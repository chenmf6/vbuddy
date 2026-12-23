# Design: 技术设计与关键决策

## 分层

Web (Next.js App Router) → API (Fastify + SSE Hub + LangGraph) → Worker (PG SKIP LOCKED) → PostgreSQL + 文件卷。

详见 `docs/ARCHITECTURE.md`。

## 关键决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 实时通道 | SSE | 服务端单向流式输出，自带断线续传，任务状态复用同一通道 |
| 任务队列 | PG `SKIP LOCKED` | 少一个中间件；状态变更与资产落库同事务，一致性强；多实例无重复消费 |
| Agent 编排 | LangGraph + PostgresSaver | 有状态、可中断恢复，契合长流程创作对话 |
| 模型接入 | Provider Registry + Mock | 免 key 离线可跑，预留真实适配器 |
| 可观测 | 自研 `trace_spans` | 零外部依赖，trace_id 贯穿全链路 |

## 关键流程

### Agent 改画布
tool 写 `assets`（新 version）+ `projects.canvas_json` → SSE 推 `canvas.patch` → 前端 React Flow 增量渲染。

### 可靠任务
1. API 事务内写 `generation_tasks(pending)` + `task_events(queued)`
2. Worker 轮询：`SELECT ... FOR UPDATE SKIP LOCKED` 抢占置 `running`，记 `locked_by` + `heartbeat_at`
3. Provider 执行成功 → 写 `assets` + 置 `succeeded`；失败 → `attempt++`，按 `run_after` 指数退避重试，超 `max_attempts` 置 `failed`
4. 协调器回收 `heartbeat_at` 超时的 `running` 任务重新入队
5. SSE 广播 `task.status`
