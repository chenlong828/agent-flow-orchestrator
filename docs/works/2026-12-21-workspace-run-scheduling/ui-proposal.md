---
layer: works
module: global
status: active
updated: 2026-12-22
procedure: 2026-12-21-workspace-run-scheduling
level: P1
---

# UI 提案：同工作区多运行排队与人工等待调度

> 面向 `agent-flow-ui`。后端已实现并验证；本仓库不改 UI。UI 只调用编排侧 `/api/v1`，不直连 client。
> 本文按当前实现与 `agent-flow-ui` 现有结构（2026-12-22）整理。接口权威是 [`CMP-http-gateway` §4.1.1](../../design/components/http-gateway/spec.md) 与运行时 `GET /openapi.yaml`；本文只列 UI 需要感知的差异与建议交互。
>
> 2026-12-23 后续：运行队列页需要按真实执行顺序展示 `running + queued` 排序列表并支持取消；该后续的接口与 UI 交接见 [`REQ-0014`](../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md) 和 [`2026-12-23-run-list-queue-order/ui-handoff.md`](../2026-12-23-run-list-queue-order/ui-handoff.md)。本文 §8 中“不提供队列位置/顺序”的早期边界由该后续替代。

## 1 结论

后端现在允许同一工作区有多个未结束的运行：同一时刻**最多一个 `running`**，其余运行在 `queued` 等待工作区执行位；`waiting_confirm` / `waiting_resume` 运行也释放执行位。新运行、人工确认后的运行、超时续跑后的运行都可能先进入 `queued`，等工作区空闲后自动继续。

UI 的核心改动是：

1. 认识新运行状态 **`queued`**，显示「排队中」并纳入「进行中」。
2. **`queued` 也属于活动态**：详情页继续轮询、列表和详情都提供终止操作。
3. **人工决策/续跑后的响应可能是 `queued`**，不能再一律提示「已派发/等待客户端执行」。
4. 修正两条已过期的文案：`waiting_resume` 不再占用工作区、续跑后节点可能先「待执行」而不是直接「已派发」。
5. 移除旧的 `409 run_conflict` 前端错误映射（后端已不再返回）；启动第二个运行不再被拒绝。

**不新增端点、不新增 DTO 字段、不改执行面协议、不需要 client 改动。** 新增的是 `RunState` 的一个枚举值 `queued`。当前没有队列位置、预计等待时间、手动调序或优先级的公开接口。

## 2 UI 需要感知的状态

### 2.1 `RunState.queued`

| 值 | 文案建议 | 含义 | 关键字段 |
|---|---|---|---|
| `queued` | 排队中 | 当前节点已就绪，等待所属工作区执行位；不是失败，也不是终止 | `outcome=null`、`finishedAt=null`、`archiveState` 不推进 |

- 新启动的运行可能处于 `queued`。
- 人工答复后（`POST .../decision`）的运行可能从 `waiting_confirm` 进入 `queued`。
- 超时续跑后（`POST .../resume`）的运行可能从 `waiting_resume` 进入 `queued`。
- `queued` 会过渡到 `running`；不需要用户刷新页面。
- `created` 仍在枚举里兼容历史数据，但新运行从 `queued` 开始；UI 可以继续保留它的展示。

### 2.2 `RunNodeState.queued`

- 节点枚举没有新增值；`queued` 本来就存在。
- 当运行 `queued` 时，当前节点通常也是 `queued`。节点 `taskId` 可能为空（尚未派发），也可能保留旧任务（超时续跑等待执行位）；**不要用 `taskId` 判断是否失败或是否应该显示继续按钮**。
- 业务判断以 `run.state` 和节点 `state` 为准，不改用时间或 `taskId` 推断。

### 2.3 后端选择规则（UI 不需要实现）

工作区空闲后的选择顺序是：**已答复运行优先 → 当前运行继续 → 就绪运行 FIFO**；节点一旦选中执行，不会因为新答复中途让出。队列位置、顺序和下一次选择结果不通过 API 暴露，UI 不要展示「排在第几位」或自行按更新时间重排列表。

同一工作区同时只执行一个节点任务；列表里出现多条同工作区的未结束运行是正常的，不要在前端去重。

## 3 接口与 DTO 变化

### 3.1 端点

没有新增端点；相关端点行为调整如下：

| 端点 | 变化 | UI 处理 |
|---|---|---|
| `POST /api/v1/workflows/{id}/runs`（API-42） | 第二个及后续运行不再返回 `409 run_conflict`；成功仍为 `201 {runId}` + `Location`。运行可能是 `queued`，也可能已推进首节点 | 不要按 409 冲突处理；提示已提交，跳转详情；详情页按状态展示 |
| `GET /api/v1/runs`（API-44） | `state` 过滤支持 `queued`；排序仍按 `created_at desc` | 列表可以按 `queued` 过滤；客户端分组时请把 `queued` 放进「进行中」 |
| `GET /api/v1/runs/{id}`（API-43） | 可返回 `state=queued`；`currentNodeId` 指向排队中的当前节点 | 显示排队中；继续轮询 |
| `POST /api/v1/runs/{id}/cancel`（API-45） | 只取消目标运行；**不影响同工作区其他运行**；排队中也可取消 | 排队/运行中/等待态都显示终止；确认文案不要暗示会取消其他运行 |
| `POST .../nodes/{nodeId}/decision`（API-46） | 确认点答复后运行可进入 `queued`；`confirm` 节点的决策仍按 pass/reject 结算/回退 | 使用响应 `RunDetail` 更新页面；若 `state=queued`，不要显示成已派发 |
| `POST .../nodes/{nodeId}/resume`（API-54） | 节点先进入 `queued`，取得工作区执行位后才重开同一 task；空闲时可能立即重开 | 按钮在非 `waiting_resume` 时消失；若响应 `queued`，继续轮询并显示排队 |

`GET /api/v1/runs?state=queued` 可直接过滤：

```bash
curl 'http://127.0.0.1:3101/api/v1/runs?state=queued&limit=50'
```

### 3.2 示例：排队中的列表项

`RunSummary` 字段不变；变化只在 `state`：

```json
{
  "runId": "019b6d7e-2bd3-7d61-8a20-4d3b0a4a9a01",
  "workflowId": "019a0000-0000-7000-8000-000000000001",
  "workflowName": "示例工作流",
  "workflowRevision": 4,
  "harnessId": "019a0000-0000-7000-8000-000000000002",
  "harnessName": "local-mac-01",
  "clientId": "local-client",
  "instanceId": "019a0000-0000-7000-8000-000000000003",
  "state": "queued",
  "outcome": null,
  "currentNodeId": "n1",
  "archiveState": "none",
  "hidden": false,
  "createdAt": "2026-12-22T08:00:00.000Z",
  "startedAt": "2026-12-22T08:00:00.000Z",
  "finishedAt": null,
  "intentPreview": "实现同工作区排队"
}
```

### 3.3 示例：排队中的详情（节选）

`RunDetail` 继承 `RunSummary` 的全部字段；下面只列变化字段与当前节点（省略其他继承字段）：

```json
{
  "runId": "019b6d7e-2bd3-7d61-8a20-4d3b0a4a9a01",
  "state": "queued",
  "outcome": null,
  "currentNodeId": "n1",
  "archiveState": "none",
  "finishedAt": null,
  "nodes": [
    {
      "nodeId": "n1",
      "nodeType": "start",
      "visit": 1,
      "state": "queued",
      "taskId": null,
      "verdict": null,
      "message": null,
      "error": null,
      "expertName": "示例专家",
      "dispatchedAt": null,
      "finishedAt": null
    }
  ]
}
```

`taskId` 在上述新启动的例子中为 `null`；超时续跑等待执行位时同一节点可能是 `queued` 且保留旧 `taskId`。UI 的按钮显隐只用 `state`，不要依赖 `taskId`。

### 3.4 错误变化

- 后端不再返回 `409 run_conflict`；启动接口不再因同工作区存在其他运行而失败。
- `decision` / `resume` 的 `409 invalid_state` 仍可能出现，表示状态已变化（例如已被别人处理或已进入其他状态）；按现有刷新/提示方式处理。
- 其他 400/404/503 语义不变。

## 4 当前 UI 需要核对的位置

以下按当前 `agent-flow-ui` 仓库结构整理；具体实现由 UI 仓库决定。路径链接指向 sibling 仓库，便于交接核对。

| 位置 | 当前行为 | 建议 |
|---|---|---|
| [`assets/js/run/data.js`](../../../../agent-flow-ui/assets/js/run/data.js) | `RUN_STATE` 没有 `queued`；`ACTIVE_STATES` 没有 `queued`；`conflictText` 仍映射 `run_conflict` | 增加 `queued: '排队中'`；把 `queued` 加入 `ACTIVE_STATES`；删除 `run_conflict` 文案分支 |
| [`assets/js/pages/instances.js`](../../../../agent-flow-ui/assets/js/pages/instances.js) | `TAB_STATE.进行中` 只有 `created`/`running`；`stateTag` 对未知状态回落灰色；终止按钮依赖 `ACTIVE_STATES` | `进行中` 加入 `queued`；为 `queued` 明确标签/色调；确认终止按钮在排队行出现 |
| [`assets/js/pages/instance-detail.js`](../../../../agent-flow-ui/assets/js/pages/instance-detail.js) | 详情页轮询与终止按钮依赖 `ACTIVE_STATES`；只有 `waiting_resume` 的运行级横幅；`waitingBannerHTML` 仍提示「等待期间该工作区不能启动新的运行」；续跑 toast 固定为「已提交，等待客户端执行」 | 加入 `queued` 活动态；新增排队横幅；删除工作区被占用的旧文案；按响应状态给续跑/决策提示 |
| [`assets/js/run/node-view.js`](../../../../agent-flow-ui/assets/js/run/node-view.js) | 节点等待继续卡提示「继续后节点回到『已派发』」 | 改为「继续后节点进入『待执行』，取得工作区执行位后再变为『运行中』」 |
| [`assets/js/pages/instances.js`](../../../../agent-flow-ui/assets/js/pages/instances.js) 的启动成功提示 | 固定提示「已发起运行」；启动接口返回只有 `runId` | 可改为「已提交运行；工作区忙时会自动排队」，让用户对进入排队有预期 |
| [`assets/js/run/data.js`](../../../../agent-flow-ui/assets/js/run/data.js) 的冲突文案 | 「同一工作区已有进行中的运行，请先结束它」 | 这是旧 `run_conflict` 的文案，后端已不会返回；删除，避免误导 |

最小改动可以用如下映射表达（名称仅示意）：

```js
// assets/js/run/data.js
RUN_STATE.queued = '排队中';
export const ACTIVE_STATES = ['created', 'queued', 'running', 'waiting_confirm', 'waiting_resume'];

// assets/js/pages/instances.js
TAB_STATE.进行中 = ['created', 'queued', 'running'];
```

`queued` 建议使用中性/等待类色调（例如与节点 `queued` 一致的灰色），不要用失败红或成功绿。`NODE_STATE.queued` 已有「待执行」文案，可以保持；若产品希望更精确，可改为「等待执行位」，但不要改变枚举值。

## 5 建议交互

### 5.1 运行列表

1. 状态标签：`queued` 显示「排队中」；列表仍保留在「全部」，并出现在「进行中」Tab。
2. 运行操作：排队中的运行仍显示「终止」（由活动态驱动）；不要显示「去确认」或「去继续」。
3. 列表行不展示队列位置或预计时间；等待时间不设失败阈值，继续由详情页轮询。
4. 列表排序沿用 API 的 `created_at desc`；不要为了排队运行单独置顶或按状态重排，除非产品另行定义。
5. 同工作区出现多条未结束运行是正常的；不要按 `workspacePath`/`instanceId` 去重。

### 5.2 运行详情

新增排队中的运行级横幅（`queuedBannerHTML` 或扩展 `waitingBannerHTML`），建议：

- 标题：「排队中，等待工作区执行位」
- 正文：「当前工作区正在执行其他运行。当前节点结束后，本运行会自动开始或继续。」
- 底部：「等待期间可终止本次运行；不会影响同工作区其他运行。」
- 操作：沿用页头「终止」即可；如果横幅内放按钮，只放「终止」，不要放「继续执行」或「去确认」。
- 轮询：`queued` 必须加入 `ACTIVE_STATES`，保证详情页继续以现有节奏拉取，运行被选中后自动切到「运行中」。
- 横幅在 `state` 变为 `running` 后自动消失；不需要手动刷新或额外通知。

### 5.3 人工确认与超时续跑

- 提交确认/续跑前仍按现有逻辑禁用按钮；收到 `200` 后用响应 `RunDetail` 更新页面。
- 如果响应 `state=queued`：
  - 提示改为「已提交，排队等待执行位」；
  - 页面显示排队横幅，继续轮询；
  - 不要提示「已派发」「等待客户端执行」；不要重新出现确认/继续按钮（节点已不在等待态）。
- 如果响应 `state=running` 且节点 `dispatched`，才使用现有的「已提交，等待客户端执行」提示。
- `waiting_resume` 横幅中的旧文案必须替换为：「等待期间不占用工作区执行位，其他运行可以继续；继续后本运行可能需要排队等待执行位。」（原「等待期间该工作区不能启动新的运行」已不成立。）
- 节点等待继续卡中的「继续后节点回到『已派发』」也要改为「继续后节点进入『待执行』，取得工作区执行位后再变为『运行中』」。

### 5.4 终止

- 排队中的运行没有在跑任务；终止是直接结束本次运行。
- 建议终止确认文案统一说明：「只结束本次运行；如当前有执行中的节点会被取消；不会影响同工作区其他运行。」
- 取消请求成功后刷新当前运行；其它运行的列表/详情状态由各自轮询更新。
- `queued` 运行也可以取消，不需要先等它开始执行。

### 5.5 启动

- 启动成功仍返回 `{runId}`；无论立刻执行还是排队，都先提示已提交并跳转详情。
- 启动弹窗不要因为 201 后短时间没有任务日志就当作失败；详情页按 `queued` 继续轮询。
- 旧 UI 的 `409 run_conflict` 错误提示应删除或不再期待；如果后端返回其他 409，仍沿用现有统一处理。

## 6 文案速查

| 位置 | 建议文案 |
|---|---|
| 运行状态 | 排队中 |
| 节点状态 | 待执行（现有） |
| 详情排队横幅 | 排队中，等待工作区执行位 |
| 排队横幅正文 | 当前工作区正在执行其他运行。当前节点结束后，本运行会自动开始或继续。 |
| 排队横幅底部 | 等待期间可终止本次运行；不会影响同工作区其他运行。 |
| waiting_resume 期间提示 | 等待期间不占用工作区执行位，其他运行可以继续；继续后本运行可能需要排队等待执行位。 |
| 节点等待继续卡 | 继续后节点进入「待执行」，取得工作区执行位后再变为「运行中」。 |
| 确认/续跑后排队 | 已提交，排队等待执行位 |
| 确认/续跑后已派发 | 已提交，等待客户端执行（现有） |
| 启动成功 | 已提交运行；工作区忙时会自动排队 |
| 终止确认 | 只结束本次运行；如当前有执行中的节点会被取消；不会影响同工作区其他运行。 |
| 旧错误文案 | 删除「同一工作区已有进行中的运行，请先结束它」 |

## 7 验收清单

1. 工作区已有运行在执行时启动另一个运行：返回 201，不出现 `run_conflict`；列表「进行中」包含它，标签为「排队中」；行内有终止操作。
2. 打开排队运行详情：显示排队横幅、无确认/继续按钮、有终止按钮；页面持续轮询；当前运行结束后自动切到「运行中」，不需要手动刷新。
3. 一个运行在 `waiting_confirm` 时提交确认/续跑：若工作区忙，响应为 `queued`；页面保持轮询，提示「已提交，排队等待执行位」，不出现旧的「等待客户端执行」提示。
4. `waiting_resume` 运行页面显示新文案，不再声称占住工作区；节点等待继续卡的续跑提示不再说直接「已派发」。
5. 取消排队中的运行：只有目标运行变为已终止；同工作区正在执行的运行继续正常执行，列表/详情不受影响。
6. 取消确认文案不再暗示取消同工作区其他运行。
7. 排队等待较久时页面不自动判失败、不显示队列位置/预计时间；后端没有提供这些字段。
8. 旧 `run_conflict` 错误分支已删除或不会命中；其他 409（如 `invalid_state`）仍按现有方式刷新并提示。

## 8 边界与发布

- **不新增**：队列位置/顺序数字、预计开始时间、手动调序、优先级控制、暂停/恢复、按运行取消端点、人工备注输入、SSE/推送、client 改动。
- **不展示**：`queued_at` / `answered_at` / `continuation_at`（后端内部字段，不在 DTO）；UI 不要从时间差推算队列位置。
- **耗时展示**：现有列表/详情的耗时从 `startedAt` 起算，会包含排队和人工等待时间；本期没有分段耗时字段。若产品需要「实际执行耗时」，需另立需求。
- **兼容**：`RunState.created` 仍保留；新运行从 `queued` 开始。旧数据按原状态展示。
- **发布顺序**：后端已实现并验证；建议与 UI 同批发布。旧 UI 遇到 `queued` 会显示原始值、详情可能停止轮询且列表不显示终止按钮，因此 UI 未接入前不要把该能力作为用户可用能力暴露。
- **回滚**：UI 回退到旧映射后会再次遇到上述未知状态问题；不要只回退 UI。若回退到旧后端，旧后端的 `run_conflict` 行为会恢复；本 UI 修改应以后端版本配套发布。

## 9 参考

- 需求：[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)
- 场景：[`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)
- 后端结果：[`result.md`](result.md)
- HTTP 契约：[`CMP-http-gateway` §4.1.1](../../design/components/http-gateway/spec.md)
- 运行时 OpenAPI：[`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)（API-42/44/45/46/54；`RunState` 含 `queued`）
- 运行/调度设计：[`CMP-run-orchestrator`](../../design/components/run-orchestrator/spec.md)、[`CMP-scheduler`](../../design/components/scheduler/spec.md)
