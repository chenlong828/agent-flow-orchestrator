---
layer: works
module: global
status: closed
updated: 2026-12-21
procedure: 2026-12-21-workspace-run-scheduling
level: P1
---

# 工序：同工作区多运行的排队与人工等待调度

## 1 背景

用户提出同一工作区在并发执行调度任务时的排队需求，并确认按 [`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md) 实现。当前 `CMP-run-orchestrator` 用「同一 `instance_id` 最多一个活跃 run」阻止第二个 run，人工等待期间 workspace 实际空闲但仍被活跃 run 占住；`CMP-scheduler` 的排队只按任务创建时间 FIFO，没有已答复优先，也按 client 全局 digest 过滤跨 workspace 任务。

本工序按 P1 走设计确认后再编码；设计见 [`design.md`](design.md)。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| 同一 workspace 多个 run 排队、`queued` 状态、工作区执行位选择 | 同一 workspace 同时执行多个节点任务；fan-out |
| 人工等待（`waiting_confirm` / `waiting_resume`）释放执行位，答复后按答复时间优先 | 跨 workspace 迁移 run |
| 跨 workspace 按 `capacity.free` 并行；技能集校验按 instance | 改 client 执行面协议或 client 代码 |
| 新增 `RunState.queued`，移除 `run_conflict` | UI 实现（`agent-flow-ui` 独立项目） |
| 调度器任务优先级、run 任务按实例串行、任务级取消 | 手动调序、队列上限、失败节点自动重试 |
| 任务按 `run_id` 隔离提示词历史 | 改手工任务（无 `runId`）的并发能力 |

## 3 定级与门禁

**P1**：新增/修改核心公共契约（`RunState`、启动语义、调度器任务契约、提示词读契约），修改 `workflow_run` / `run_node` / `task` 的 schema 与不变量，热路径派发裁决发生变化，数据关联扩展。按 `arch-design-spec`，P1 须人参与组件切分与契约确认，设计冻结后才编码；本工序设计已确认并完成实现。

## 4 验收标准

1. 同一 workspace 第二个 run 不再返回 `409 run_conflict`，进入 `queued`；空闲时按原路径派发首节点。
2. 同一 workspace 同一时刻只执行一个 run 的节点任务；run 被答复优先、当前 run 继续、FIFO 的规则选择；没有就绪 run 时等待。
3. `waiting_confirm` / `waiting_resume` 释放执行位；人工答复可以按答复时间排序优先。
4. 不同 workspace 可按 client 可用容量并行；同一 client 下不同技能集不再被全局 digest 门禁串行；同实例 `S-06` 保持。
5. 任务级取消只影响目标 run；提示词历史按 run 隔离；重启后队列顺序与答复优先级不丢。
6. 新场景 `SCN-0312` 3 正 1 反通过；`SCN-0301`、`SCN-0201`、`SCN-0303`、`SCN-0309` 的更新断言通过；`bun run check` 全绿；`bun run quality:report` 无新增违规。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-WRS-01` | design | global | 现状盘点、候选方案、P1 设计 | 完成（2026-12-21，见 [`design.md`](design.md)） |
| `T-WRS-02` | review | global | P1 人工确认：组件边界/契约/数据 | 完成（2026-12-21，设计确认；组件名改为 `CMP-run-orchestrator`） |
| `T-WRS-03` | change | platform | 迁移 `0004`/`0005`：run 状态与队列字段、node 待答复、task 调度字段与回填、移除旧活跃 run 索引 | 完成 |
| `T-WRS-04` | change | kernel | 移除 `run_conflict` 错误 | 完成 |
| `T-WRS-05` | change | scheduler | 任务优先级、按实例 run 串行、按实例 digest、任务级取消、按 run 的提示词读 | 完成 |
| `T-WRS-06` | change | run | `queued` 状态、工作区选择、人工等待与答复、取消、提示词隔离、恢复 | 完成 |
| `T-WRS-07` | change | http-gateway | `RunState.queued`、启动语义、OpenAPI 与错误映射 | 完成 |
| `T-WRS-08` | verify | global | `SCN-0312` 3+1、更新影响场景、组件与 HTTP 测试 | 完成 |
| `T-WRS-09` | review | global | P1 最终确认、评审、结果与文档收口 | 完成 |

## 6 装载清单

- 需求：[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)
- 设计：[`design.md`](design.md)
- 现行规格：[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`executor-http-v3.md`](../../design/contracts/executor-http-v3.md)、[`instance/spec.md`](../../design/components/instance/spec.md)
- 代码落点：[`run/`](../../../src/components/run)、[`scheduler/`](../../../src/components/scheduler)、[`executor-backend.ts`](../../../src/executor-backend.ts)、[`http-gateway/routes/run.ts`](../../../src/components/http-gateway/routes/run.ts)
- 迁移：[`db/migrations/0001_baseline.sql`](../../../db/migrations/0001_baseline.sql)、[`0002_run_hidden.sql`](../../../db/migrations/0002_run_hidden.sql)、[`0003_workspace.sql`](../../../db/migrations/0003_workspace.sql)、[`0004_workspace_run_scheduling.sql`](../../../db/migrations/0004_workspace_run_scheduling.sql)、[`0005_drop_active_run_index.sql`](../../../db/migrations/0005_drop_active_run_index.sql)
- 测试：[`tests/components/run/service.test.ts`](../../../tests/components/run/service.test.ts)、[`tests/components/scheduler/service.test.ts`](../../../tests/components/scheduler/service.test.ts)、[`tests/components/http-gateway/run-*.test.ts`](../../../tests/components/http-gateway)
- 场景：[`SCN-0301`](../../design/scenarios/workflow-orchestration/workflow-execution/run-start-and-node-advance/scenario.md)、[`SCN-0303`](../../design/scenarios/workflow-orchestration/workflow-execution/confirm-and-run-control/scenario.md)、[`SCN-0309`](../../design/scenarios/workflow-orchestration/workflow-execution/run-node-prompt-observability/scenario.md)、[`SCN-0201`](../../design/scenarios/workflow-orchestration/execution-scheduling/executor-task-dispatch/scenario.md)

## 7 确认记录

- 2026-12-21 需求澄清：同 workspace 多 run 排队、同一时刻一个节点任务；全局就绪队列 + 每 workspace 一个执行位；节点结算后检查、已答复优先；`waiting_confirm` / `waiting_resume` 都释放；`queued` 状态；调度器按 instance 校验 digest 纳入本需求。见 REQ-0011 §6。
- 2026-12-21 用户确认并授权实现；P1 设计确认：采用方案 A，组件 `CMP-run` 更名为 `CMP-run-orchestrator`（规格目录 `docs/design/components/run-orchestrator`），代码目录与公开标识符保持；其余设计按 `design.md` 执行。确认后开始编码。
