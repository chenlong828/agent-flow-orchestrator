---
layer: works
module: run
status: active
updated: 2026-12-11
procedure: 2026-12-11-run-node-prompt-observability
level: P2
---

# P2 影响规格：启动诉求与节点历次提示词

> 评审对象是 UI 提案的两个加法契约。本文只写后端落点、契约 diff、归属算法与验证；UI 侧结构见 UI 提案 §5。

## 1 变更说明

两处加法，向后兼容，无数据库迁移：

| 契约 | 形状 | 数据来源 |
|---|---|---|
| A | `RunDetail.intentMarkdown: string` | `workflow_run.intent_markdown`（启动时冻结） |
| B | `GET /api/v1/runs/{id}/nodes/{nodeId}/prompts` → `RunNodePromptList` | `task.prompt`（调度器唯一权威） |

不做：`RunSummary` 加 `intentMarkdown`；`RunNodeView` 加 `prompt`；run 直连 `task` 表；读取时重算 prompt；把 prompt 复制到 run/artifact。

## 2 契约 diff

### 2.1 `CMP-run` 类型

```ts
type RunDetail = RunSummary & {
  // ...
  intentMarkdown: string; // 新增
};

type RunNodePromptState = "queued" | "dispatched" | "done";

type RunNodePromptView = {
  visit: number;
  taskId: string;
  attempt: number;
  state: RunNodePromptState;
  prompt: string;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
};

type RunNodePromptList = { runId: string; nodeId: string; items: RunNodePromptView[] };

// RunService
listNodePrompts(input: { runId: string; nodeId: string }): Promise<RunNodePromptList>;
```

`RunNodePromptState` 是 run 侧自己声明的闭集，不用 `TaskState` 类型直接出现在 run 的公开契约里；值相同，映射时逐字段赋值。

### 2.2 `CMP-scheduler` 只读端口

```ts
type TaskPromptView = {
  taskId: string;
  attempt: number;
  state: TaskState;
  prompt: string;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
};

type SchedulerPromptRead = {
  listTaskPrompts(input: {
    instanceId: string;
    nodeId: string;
    from: Date;
    to: Date;
  }): Promise<TaskPromptView[]>;
};

type SchedulerHandle = SchedulerService & SchedulerPresenceRead & SchedulerPromptRead;
```

- `SchedulerService` 本体不加方法（与 `presence` 同模式：只读端口挂到组合 handle）。
- 查询：`task where instance_id = $1 and node_id = $2 and created_at between $3 and $4 order by created_at asc, id asc`；复用 `task` join `instance` 的既有 `SELECT`。
- 校验：`instanceId` 走 `ensureUuid`；`nodeId` 非空且 ≤200；`from`/`to` 是合法 `Date`。

### 2.3 `CMP-http-gateway`

- `API-62 GET /runs/{id}/nodes/{nodeId}/prompts`，`200 RunNodePromptList`；`400`/`404`/`500`/`503` 沿用现有响应。
- `RunDetail.required` 与 `properties` 增加 `intentMarkdown`。
- 计数：产品端点 67 → 68、operation 68 → 69、path 50 → 51、`x-api-count` 67 → 68。
- 路由放在 `nodes/{nodeId}` 分支，复用 `assertNodeId`；非 GET 返回 `404`。

## 3 数据归属与分层

- `task` 仍是调度器的唯一写入口与权威；run 只经 `SchedulerPromptRead` 读，不导入 scheduler store、不写 `task`。
- `run_node` 仍归 run，作为「第几轮」的锚点来源。
- 不新增组件、不新增依赖、不改迁移；`task` 表无新列。

## 4 visit 归属算法

输入：本 run 的 `run_node` 行（按 `node_id` 过滤、按 `visit` 升序）与该 instance 该节点在 run 时间窗内的 task（按 `createdAt` 升序）。

1. 时间窗：`from = run.created_at`，`to = run.finished_at ?? clock.now()`。同一工作区并发 run 由 `run_conflict` 阻止；串行 run 复用 instance，因此必须用时间窗限定本次 run。
2. 跳过 `task_id === null` 的节点行（从未派发或 confirm 节点）。
3. 以每轮当前 `task_id` 为锚点：把「上一锚点之后、本锚点之前（含）」的 task 全部归入本 visit。确认点续跑替换锚点后，被替换的初始 task 仍在锚点之前，归入同一 visit。
4. 锚点之后仍有 task（派发已提交、节点行读取更早的竞态）：归入最后一轮，不丢弃；下一次请求恢复正确归属。
5. 锚点指向的 task 已不存在（异常清理）：跳过该锚点，`cursor` 不前移，后续锚点仍能覆盖。
6. 排序：`visit` 升序，同 `visit` 按 `createdAt` 升序（task 查询已按此排序）。

边界：

- `confirm` 节点不派发任务，`items: []`；图中节点从未派发也返回空列表，不是 404。
- 节点不在 `RunDetail.graph` 快照 → `404`。
- 超时续跑是同一 task 增加 `attempt`，不新建 task，仍一条 item。
- 时间窗边界按毫秒闭合；串行 run 的下一次 `created_at` 不会早于上一次 `finished_at`，实际不会有跨 run 泄漏；测试显式覆盖连续两次 run。
- 若未来允许同一 instance 并发 run，时间窗失效，应改为在 task 上持久化 `run_id`/`visit`。本轮不做。

## 5 测试计划

| 层 | 测试 | 覆盖 |
|---|---|---|
| scheduler | `listTaskPrompts` 返回 7 字段、`createdAt` 升序、时间窗外与别的 node/instance 不返回、空数组、非法入参 | 端口契约 |
| run | `get` 返回 `intentMarkdown` 且与入参一致；`list` 项无该字段 | 契约 A |
| http-gateway | `TC-RUN-033`（R1）意图原文 + 基本 prompts；`TC-RUN-034`（R2）确认点续跑同 visit 两条；`TC-RUN-035`（R3）回退 visit 2 + 连续两次 run 隔离；`TC-RUN-036`（N1）confirm/未派发空列表、404、400、POST 404、无 `sessionId`/`attemptId` | 契约 B 端到端 |
| openapi | 计数 51/69/68、`API-62`、schema 可解析、`RunDetail.required` 含 `intentMarkdown` | 契约漂移 |

只读性断言放在 `TC-RUN-036`：请求前后 `workflow_run.updated_at`、`run_node.updated_at`、`task.state` 不变。

## 6 兼容与回滚

- 两个契约都是加法：旧客户端忽略 `intentMarkdown` 与新端点；新 UI 对字段缺失显示「后端未返回」。
- 无迁移，回滚只需回退代码；`task` 数据不受影响。
- 响应体积：`intentMarkdown` 上限 256 KiB，只随详情返回（含 decide/resume/cancel 的 `RunDetail`）；prompt 单条上限 1 MiB，跳转面懒加载，不做分页。

## 7 决策与被否决方案

| 方案 | 结论 |
|---|---|
| run 时间窗 + `run_node` 锚点（本方案） | 采用：不改表，覆盖当前「一个 instance 同一时刻只有一个活跃 run」的模型 |
| `task` 加 `run_id`/`visit` | 本轮不做：要迁移并把 run 概念带进调度器；列为未来演进（并发 run 出现时） |
| 只 join `run_node.task_id` | 否决：确认点续跑会丢初始 prompt |
| 只按 `instance_id + node_id` 查 task | 否决：串行运行共享 instance，会混入历史 run |
| `RunNodeView`/轮询带 prompt | 否决：详情与 5 秒轮询负载爆炸 |
| 读取时重新 `composeNodePrompt` | 否决：专家/工作流已演进，历史 prompt 会漂移 |
| 复用会话 SSE 的 `kind:"prompt"` | 否决：只在实时流、会截断、不是历史证据 |

## 8 待定

- 端点名 `prompts`、schema 名 `RunNodePrompt*`、API 编号 `API-62` 沿用提案默认值；后端评审如改名，同步规格与 UI。
- 若后续 UI 需要按 `visit` 过滤或下载，另立契约；本轮不做。
