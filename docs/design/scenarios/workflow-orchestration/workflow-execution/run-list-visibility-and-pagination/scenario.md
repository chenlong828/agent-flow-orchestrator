---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-10
flow: FLOW-RUN-005
scenario: SCN-0308
domain: 工作流编排
valueStream: 工作流运行
title: 运行列表可见性与分页
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/commands.ts
    symbol: createCommands
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4 状态机与不变量
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
tests:
  - role: R1
    id: TC-RUN-029
  - role: R2
    id: TC-RUN-030
  - role: R3
    id: TC-RUN-031
  - role: N1
    id: TC-RUN-032
externalRefs: []
---

# 运行列表可见性与分页

## 1 场景与价值

运行观察者打开「运行实例」列表，看到按创建时间倒序排列的运行。已完成或 demo 测试产生的运行会长期堆积；观察者把其中一条或多条**已结束**运行标记为隐藏后，默认列表与状态计数不再包含它们；需要时通过「显示已隐藏」查看并取消隐藏。后端列表支持服务端分页与多状态筛选，但 UI 是否接入分页由 `agent-flow-ui` 的 `OQ-9` 决定，未裁定前 UI 仍一次取 200 条。

结果：列表保持可读，正在跑、待确认或近期关心的运行不被历史/demo 记录淹没；历史运行仍可按 ID 访问、可取消隐藏，不删除任何运行产物。

前置：运行已创建；隐藏操作只针对已进入终态 `done` 的运行。

## 2 入口

- HTTP 读：`GET /api/v1/runs`（`hidden`、可重复 `state`、`limit`/`offset`）。
- HTTP 写：`PATCH /api/v1/runs`（`runIds`、`hidden`）。
- 领域：`CMP-run-orchestrator` 的 `list` 与 `setVisibility`。
- 详情：`GET /api/v1/runs/{id}` 返回 `hidden`，隐藏不阻止直接访问。

## 3 运行序

流程定义：`FLOW-RUN-005`。

1. 观察者打开列表：`GET /runs?limit=20&offset=0`，不传 `hidden` 等价于 `hidden=false`；服务端只返回 `hidden=false` 的运行，按 `created_at desc, id desc` 排序并返回 `total`。
2. 切换状态 Tab：前端按 Tab 传 `state`，例如「进行中」传 `state=created&state=running`；服务端把多个状态取并集，分页与 `total` 在同一筛选下计算。
3. 观察者勾选一条或多条已结束运行并点「隐藏」：`PATCH /runs`，`{runIds:[...], hidden:true}`；服务端在单事务内锁全部目标行，确认都存在且状态均为 `done` 后统一写入 `hidden=true`，返回 `{hidden:true, updated:n}`。
4. 列表刷新：默认查询不再返回隐藏行；观察者打开「显示已隐藏」时传 `hidden=all`，隐藏行以「已隐藏」标识展示，可再次调用 `PATCH /runs`、`hidden:false` 取消隐藏。
5. 直接打开隐藏运行的详情：`GET /runs/{id}` 仍返回完整 `RunDetail` 与 `hidden=true`；运行状态、节点、会话日志与归档均不受影响。

失败路径：

- 批量中任一 runId 不存在 → `404 not_found`；整批不写入。
- 批量中含未结束运行且 `hidden=true` → `409 invalid_state`（`details.reason=run_not_done`）；整批不写入，已结束运行也不会被部分隐藏。
- `hidden` 非 `true/false/all`、`state` 非法、`runIds` 为空/超 200/重复/非 UUID → `400 validation_error`，不写库。
- 重复隐藏或取消隐藏同一批 → `200`，`updated=0`，不报错。
- 分页 `offset` 超出总数 → `200` 空 `items`，`total` 保持筛选后的总数。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`RunSummary`/`RunQuery`/`setVisibility`。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4 状态机与不变量：`hidden` 不参与状态机、节点推进、归档与实例占用。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-44`、`API-61` 与错误映射。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.9 运行编排 DTO：`RunSummary.hidden` 与 `RunVisibilityPatch`/`RunVisibilityResult`。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-029` | 默认列表返回全部未隐藏运行；隐藏一条后默认列表 total 减 1；`hidden=true` 只返回该条；`hidden=all` 返回全部；详情仍可读且 `hidden=true` |
| R2 | `TC-RUN-030` | 批量隐藏两条 `done` 返回 `updated=2`；重复隐藏 `updated=0`；批量取消隐藏 `updated=2`；列表恢复可见 |
| R3 | `TC-RUN-031` | `state=created&state=running` 返回并集；`state=done&limit=2&offset=0/2` 分页内容与 `total` 正确；越界 offset 返回空页但 `total` 不变；隐藏过滤与状态/分页叠加 |
| N1 | `TC-RUN-032` | 隐藏未结束运行 `409 invalid_state/run_not_done` 且整批不写；未知 runId `404` 且已结束项未被部分隐藏；`hidden=maybe`、`state=bogus`、空/重复 `runIds`、非布尔 `hidden`、未知字段均 `400` |

测试落点：`tests/components/http-gateway/run-visibility.test.ts`；迁移与索引断言在 `tests/db/schema.test.ts`。

## 6 覆盖边界

- 不覆盖 UI 的翻页器、勾选列与「显示已隐藏」交互；这些由 UI 项目按 [`ui-handoff.md`](../../../works/2026-12-10-run-visibility-pagination/ui-handoff.md) 接入。UI 服务端分页受 `OQ-9` 约束，未裁定前不实现。
- 不覆盖按用户隔离、自动隐藏规则、运行删除与产物清理。
- 不覆盖工作流定义列表、专家/Skill/Harness/工具列表的隐藏或分页。
- 不覆盖运行状态机、节点推进、确认、续跑、取消与归档；`hidden` 不改变这些行为。
