# 启动与验收

> 从项目验收目标中提纯的工程内容，仅描述如何启动与验证系统本身。

---

## 1. 一键启动

```bash
cd /Users/chenKS/Documents/jd/美图/vbuddy

# 1) 安装依赖（由用户在自己终端执行；CLI 环境有文件系统代理限制）
export PATH="/Users/chenKS/.nvm/versions/node/v22.14.0/bin:$PATH"
pnpm install

# 2) 起基础设施
docker compose up -d

# 3) 建表与迁移
pnpm db:migrate

# 4) 启动 Web + API + Worker
pnpm dev
```

### 启动判定

| 检查 | 命令 / 现象 | 通过标准 |
|---|---|---|
| 基础设施健康 | `docker compose ps` | postgres `healthy`，无 `exited` |
| API 存活 | `curl localhost:4000/health` | 返回 `{"status":"ok","db":"up"}` |
| Web 可访问 | 打开 `http://localhost:3000` | 渲染三栏工作台 |
| Worker 在线 | `docker compose logs worker \| tail` | 出现 `worker started, polling tasks` |
| 空项目可建 | 点「New Project」 | `projects` 出现 1 行，画布初始化完成 |

> 启动判定不通过 → 不进入后续任何阶段。

---

## 2. 核心流程冒烟基准（S1~S6）

测试数据创意：「一只小红豆在清晨的街道上奔跑，最后跳进一杯冒着热气的咖啡里。」

在**同一个 Project、一块画布**内完成 6 步：

| 步 | 动作 | 通过标志 | 验收证据 |
|---|---|---|---|
| S1 | 对话发创意 | 流式吐字 + 工具调用 + 画布新增 Story/Character/Scene 节点 | `messages` 有 tool_calls；`assets` 新增 3 类；SSE 收到 `token`/`tool_call`/`canvas.patch` |
| S2 | 对话「拆成 3 个分镜」 | 画布出现 3 个 Shot 节点并按序连线 | `assets(kind=storyboard)` 3 行；`canvas_json` 更新 |
| S3 | 对话「第 2 个分镜改俯拍」 | 生成 `version=2` 快照，旧版本可查 | 同 node_id 出现 `version=2`；SSE 推 `canvas.patch` |
| S4 | 第 1 分镜「生成关键帧」 | 入队→Worker 抢占→产图→画布显示 | `generation_tasks` 状态流转完整；`task_events` 有 pending→running→succeeded；图片文件落盘 |
| S5 | 关键帧「生成 3 秒视频」 | 入队→产出 MP4→画布可播放 | `generation_tasks(type=video)` succeeded；`assets(kind=video)` 有可播放文件 |
| S6 | 全程观察 | 进度实时刷新，无整页刷新；链路可追踪 | `trace_spans` 同 trace_id 多行且含 latency_ms；任务卡片显示耗时 |

### S7 可靠性（可选 / 建议纳入）

| 步 | 动作 | 通过标准 |
|---|---|---|
| S7a 失败重试 | `MOCK_FAIL_FIRST=1` 让首个任务失败一次 | `attempt` 递增、`run_after` 指数退避、最终 succeeded |
| S7b 幂等 | 对同一分镜连点两次「生成」 | 相同 `idempotency_key` 只产生 1 条有效任务、1 份资产 |
| S7c 崩溃恢复 | `docker compose stop worker` 后重起 | 中断的 `running` 任务经 `heartbeat_at` 超时被回收并重跑完成 |

---

## 3. 完成定义（DoD）

### 功能
- [ ] 一键启动全部通过
- [ ] S1~S6 完成，每步有对应 DB 行 + UI 变化 + SSE 事件
- [ ] 全程在一个 Project、一块画布内完成，未手动改数据库
- [ ] Agent 对话与画布双向同步

### 工程质量
- [ ] `pnpm build` / `pnpm typecheck` 通过
- [ ] 无硬编码密钥；`.env.example` 齐全
- [ ] 异步任务具备状态机、幂等键、重试、心跳回收
- [ ] `trace_spans` 可按 trace_id 串起一次完整请求

### 不算达标（反目标）
- ❌ 静态画布 / 假数据，任务靠前端 `setTimeout` 模拟
- ❌ Agent 只是固定 if-else 返回文本，无真实工具调用与 checkpointer
- ❌ 模型生成写死图片 URL，无 Provider 抽象与任务队列
- ❌ 需手动改代码或手动插 SQL 才能演示
