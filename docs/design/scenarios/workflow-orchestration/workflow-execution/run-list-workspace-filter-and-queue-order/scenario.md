---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-23
flow: FLOW-RUN-009
scenario: SCN-0316
domain: 工作流编排
valueStream: 工作流运行
title: 运行列表工作区过滤与队列顺序
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
docs:
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
tests:
  - role: R1
    id: TC-RUN-050
  - role: R2
    id: TC-RUN-051
  - role: R3
    id: TC-RUN-052
  - role: N1
    id: TC-RUN-053
externalRefs: []
---

# 运行列表工作区过滤与队列顺序

## 1 场景与价值

运行队列页要针对当前 `clientId` 与 `workspacePath` 展示该工作区 `running + queued` 的运行：当前执行的运行置顶，排队运行按真实调度顺序排列，并能在列表中终止目标运行。没有工作区过滤时只能取全局 queued 再逐条查详情，产生 N+1 且刷新不同步；按创建时间排序则会隐藏「已答复优先 / 当前延续 / FIFO」的真实执行顺序。

结果：`API-44` 支持精确按工作区过滤；`sort=queue` 返回真实执行顺序；列表仍可沿用单条/批量取消接口，取消只影响目标运行。

## 2 入口

- HTTP：`GET /api/v1/runs?state=running&state=queued&clientId=<clientId>&workspacePath=<absolutePath>&sort=queue&limit=200`（`API-44`）。
- 领域：`CMP-run-orchestrator` 的 `list`；`CMP-http-gateway` 的 `listRuns`。
- 取消：`POST /api/v1/runs/{id}/cancel`（`API-45`，既有接口，语义不变）。
- UI 场景：`agent-flow-ui` 的 `SCN-0031` 工作区运行队列查看与终止；UI 需从 queued-only 更新为 running+queued 与真实顺序。

## 3 运行序

流程定义：`FLOW-RUN-009`。

1. 队列页选择 `clientId` 与 `workspacePath`，请求 `state=running&state=queued&sort=queue`；后端只返回该工作区的运行，按 running 在前、queued 按真实选择顺序排列。
2. 同一工作区的多条 queued 不去重；同路径不同 client 不混入；`workspacePath` 尾斜杠按启动规则规范化，与无尾斜杠等价。
3. 当前没有 running 时，列表第一项是最先恢复的 queued；有 running 时它占第一行，queued 依次列出。
4. UI 按返回顺序展示列表；需要位置数字时按 `offset + index + 1` 推导，不依赖额外字段。真实顺序随人工答复、节点结算和取消变化，轮询结果更新列表。
5. 列表中的 running/queued 目标都可通过现有取消接口终止；取消只影响目标，其他运行继续按原顺序或自动推进；取消后列表刷新。
6. 不传 `sort` 时保持 `created_at desc, id desc`；不传新过滤参数时既有列表行为不变。

失败路径：

- `clientId` 为空/含空白/超过 64、`workspacePath` 非绝对/超长/含控制字符 → `400 validation_error`，`details.field` 分别为 `clientId`/`workspacePath`。
- `sort=queue` 缺少 `clientId` 或 `workspacePath` → `400 validation_error`，`details.field=sort`；`state` 为空或包含 `running`/`queued` 之外的值 → `400 validation_error`，`details.field=state`；`sort` 非 `created`/`queue` → `400 validation_error`，`details.field=sort`。
- 合法过滤但无匹配 → `200 {items: [], total: 0}`，不报错。
- 取消不存在的运行 → 既有 `404`；取消其他运行不影响本列表的目标运行。

## 4 不可变引用

- [`CMP-run-orchestrator` §4.3 推进规则](../../../../components/run-orchestrator/spec.md)：工作区选择的真实顺序（已答复 > 当前运行延续 > 就绪 FIFO）。
- [`CMP-run-orchestrator` §3 公共契约](../../../../components/run-orchestrator/spec.md)：`RunQuery` 的过滤与排序、响应 DTO 不变。
- [`CMP-http-gateway` §4.1.1](../../../../components/http-gateway/spec.md)：`API-44` 与 `API-45`。
- [`REQ-0014`](../../../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md)。
- UI 侧 `REQ-0045` / `SCN-0031` 由 UI 仓库同步修订。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-050` | 同 client + 同 workspace 精确命中；同路径不同 client 隔离；`workspacePath` 尾斜杠等价；`clientId` 与 `workspacePath` 可单独使用；多条件 AND 与 `total` 正确 |
| R2 | `TC-RUN-051` | `sort=queue` 的 running+queued：running 置顶；queued 中已答复先于当前延续，当前延续先于就绪 FIFO；顺序与默认 `created_at desc` 不同 |
| R3 | `TC-RUN-052` | 从排序列表取消 queued 不影响 running；取消 running 后 queued 自动推进；剩余顺序保持；取消目标只影响自身 |
| N1 | `TC-RUN-053` | 空/非法 `clientId`、非绝对路径、`sort=queue` 缺过滤、`sort=queue` 非法状态、非法 `sort` 均返回 `400 validation_error` 且字段正确；不匹配返回空页 |

测试落点：`tests/components/http-gateway/run-queue.test.ts`；OpenAPI 结构在 `tests/components/http-gateway/openapi.test.ts`。

## 6 覆盖边界

- 不覆盖 UI 页面实现与交互；UI 队列页由 `agent-flow-ui` 接入，本文只定义后端能力。
- 不新增队列位置/预计时间字段、手动调序、优先级控制或跨工作区统一排序。
- 不改变运行选择、取消、人工等待、状态机、任务派发或客户端语义。
- 不覆盖 `waiting_confirm` / `waiting_resume` / `done` 的排序；`sort=queue` 只接受 `running`/`queued`。
