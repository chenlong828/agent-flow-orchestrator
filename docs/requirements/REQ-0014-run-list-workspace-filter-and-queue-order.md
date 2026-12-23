---
layer: requirements
module: workflow-execution
status: delivered
updated: 2026-12-23
req: REQ-0014
---

# REQ-0014 运行列表按工作区过滤与运行队列顺序

## 1 场景叙述

运行队列页要针对当前 `clientId` 与 `workspacePath`，展示该工作区的 `running` 与 `queued` 运行：当前执行中的运行在最前，其后的 `queued` 运行按真实调度顺序排列，并允许对列表中任意目标运行执行终止。当前 `GET /api/v1/runs` 只能按 `workflowId`/`state`/`hidden` 过滤，缺省按 `created_at desc` 排序；既不能精确限定当前工作区，也不能返回真实队列顺序。

本需求扩展运行列表读接口：增加 `clientId`、`workspacePath` 精确过滤；增加 `sort=queue` 返回当前工作区的真实执行顺序。列表仍返回 `Page<RunSummary>`，不新增 DTO 字段、不做迁移；取消继续使用既有运行取消接口，后端不改变取消语义。UI 队列页的实现由 `agent-flow-ui` 按其需求完成，本需求只提供后端能力与交接。

## 2 价值

不做的话，队列页只能先取全部排队运行再逐条查详情过滤，产生 N+1 且刷新不同步；即使取到当前工作区运行，按创建时间排列也不能反映真实执行先后（已答复、当前运行延续、就绪 FIFO 的调度优先级会被隐藏）。界面无法告诉用户「接下来是哪一条」，也无法保证按真实执行顺序展示和取消排队目标。

## 3 非目标

- 不新增端点，不新增 `RunSummary`/`RunDetail` 字段，不做数据库迁移。
- 不返回独立的 `queuePosition`、预计等待时间、优先级或调序接口；顺序由列表返回顺序表达，位置由 UI 按顺序推导。
- 不改变运行调度、工作区执行位、人工等待、任务优先级、取消或客户端的语义。
- 不提供 `waiting_confirm` / `waiting_resume` / `done` 的队列顺序；`sort=queue` 只接受 `running` 与 `queued`。
- 不提供跨工作区的统一队列顺序；`sort=queue` 必须同时带 `clientId` 与 `workspacePath`。
- 不实现 UI 或 client 代码；不修改工作区登记、启动、列表可见性与分页语义。

## 4 约束

- `GET /api/v1/runs`（`API-44`）新增可选查询参数：
  - `clientId`：按内核 clientId 规则校验（1–64 个非空白字符），只返回该执行节点的运行。
  - `workspacePath`：复用启动时的绝对路径规范化（必须 `/` 开头、去尾斜杠、≤1024），只返回规范化后相等的运行。
- 两个过滤参数可单独或组合使用，并与 `workflowId`、可重复 `state`、`hidden` 按 AND 叠加；无匹配返回 `200` 空页。
- `sort` 可选，缺省或 `created` 保持既有 `created_at desc, id desc`；`queue` 仅在同时提供 `clientId`、`workspacePath` 且 `state` 非空、只含 `running` / `queued` 时可用，否则 `400 validation_error`。
- `sort=queue` 的顺序：`running` 在前；其后 `queued` 按选择顺序——已答复（`answered_at` 升序）→ 当前运行延续（`continuation_at` 降序）→ 就绪 FIFO（`queued_at` 升序），同键按 id；与运行编排的工作区选择规则一致。
- 列表响应字段不变；UI 可按返回数组位置（含分页 `offset`）显示顺序。运行中的目标排在最前，是否对其编号由 UI 定义。
- 取消沿用 `POST /api/v1/runs/{id}/cancel`；单条/批量取消只作用于目标运行，后端不改取消行为。
- UI 侧 `REQ-0045` / `SCN-0031` 原先把「不展示队列顺序/位置」列为非目标；本需求确认需要真实顺序与 `running + queued` 列表，UI 侧需同步修订其需求、场景和队列页交互。此修订不在本仓库范围。

## 5 影响场景

- `SCN-0316` 运行列表工作区过滤与队列顺序（新建）：覆盖精确过滤、尾斜杠/单条件、`sort=queue` 的 running > 答复 > 延续 > FIFO、排序列表中的取消隔离与非法参数；`TC-RUN-050`～`TC-RUN-053`（3 正 1 反）。
- `SCN-0312` 同工作区多运行的排队与人工等待调度：沿用既有调度语义，不修改其断言；本需求只增加读接口的过滤与排序。
- UI 侧 `SCN-0031` 工作区运行队列查看与终止：由 `agent-flow-ui` 按本需求同步为 `running + queued` 与真实顺序；本仓库不改 UI 仓库。
- 不改变 `SCN-0309` 的提示词历史、`SCN-0301` 的运行启动、`SCN-0303` 的取消断言。

## 6 澄清记录

| 日期 | 问题 | 结论 |
|---|---|---|
| 2026-12-23 | 界面排序口径 | 展示真实执行顺序（已答复 → 当前运行延续 → 就绪 FIFO），不是创建时间排序 |
| 2026-12-23 | 列表范围 | 当前工作区的 `running` 与 `queued`；running 排在最前 |
| 2026-12-23 | 取消要求 | 排序列表中的目标可取消；沿用现有单条/批量取消接口，只取消目标 |
| 2026-12-23 | API 形状 | 不新增端点/DTO/迁移；`API-44` 增加 `clientId`、`workspacePath`、`sort=queue`；不返回独立位置字段 |
| 2026-12-23 | UI 约束 | UI 侧原有「不展示队列位置/顺序」的非目标由本需求替代，UI 需求与场景需同步更新 |

## 7 状态

`delivered`（2026-12-23）：用户确认排序列表与取消、真实执行顺序及 `running + queued`；`API-44` 的 `clientId`/`workspacePath`/`sort=queue` 已实现，`SCN-0316` 的 `TC-RUN-050`～`TC-RUN-053` 与 OpenAPI 参数测试通过。实现与交接见工序 [`2026-12-23-run-list-queue-order`](../works/2026-12-23-run-list-queue-order/result.md)。
