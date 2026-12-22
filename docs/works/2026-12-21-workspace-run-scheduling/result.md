---
layer: works
module: global
status: closed
updated: 2026-12-22
procedure: 2026-12-21-workspace-run-scheduling
level: P1
---

# 结果：同工作区多运行的排队与人工等待调度

## 1 需求

- 需求卡：[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)
- 本工序：同工作区多 run 排队、人工等待释放执行位、答复优先、跨工作区并发（`REQ-0011`）。
- 用户 2026-12-21 确认并授权实现；P1 设计确认采用方案 A，组件更名为 `CMP-run-orchestrator`。

## 2 完成内容

| 范围 | 结果 |
|---|---|
| 运行状态与队列 | 新增 `RunState.queued`；移除 `run_conflict` 与 `RunConflictError`；同一工作区最多一个 `running` run，其余 run 可在 `queued` / 等待人工并存；工作区选择按已答复 > 当前 run 连续 > FIFO |
| 人工等待 | `waiting_confirm` / `waiting_resume` 释放执行位；确认点答复写 `run_node.pending_answer`，取得执行位后再建 task；超时续跑在同一 task 上重开 |
| 调度器 | 任务投递按 `answeredAt` / `continuationAt` / `createdAt` 排序；带 `runId` 的任务按实例串行；`S-06` 按实例校验；`resumeTask` 写答复时间；新增任务级 `cancelTasks`；实例级取消保留 |
| 提示词历史 | `task.run_id` 落库并在迁移 `0004` 回填；`listTaskPrompts` 按 `runId + nodeId`；重叠 run 不再串数据 |
| 取消 | run 取消只对目标 `taskId` 调 `cancelTasks`；逗留的 client 电平仍是 `cancelInstances`，但不会影响同工作区其他 run |
| 恢复 | 启动扫描 `queued` / `running` / `waiting_confirm`；已结算任务补结算，队列顺序与答复优先级全部来自持久化字段 |
| 组件命名 | 规格目录与组件 ID 改为 `CMP-run-orchestrator`；当前设计/架构/场景/需求引用同步；代码目录与公开服务名不变；历史归档不改写 |
| 迁移 | `0004_workspace_run_scheduling.sql` 新增字段、约束与索引；`0005_drop_active_run_index.sql` 删除旧活跃 run 索引 |

## 3 验证

- 新场景：[`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)，3 正 1 反（`TC-RUN-041`～`044`）通过；补充 `TC-RUN-046`、`TC-RUN-047`。
- 影响场景：`SCN-0301`、`SCN-0303`、`SCN-0309`、`SCN-0201`、`SCN-0202`、`SCN-0204`、`SCN-0306`、`SCN-0307` 已同步；新增 `TC-RUN-045`、`TC-RUN-048`、`TC-RUN-049`、`TC-EXD-011`～`013`、`TC-EXC-006`、`TC-EXR-008`。
- 全量：`bun run check` 通过，530 pass / 1 skip / 0 fail（63 个文件，5381 expect）；`docs:check` 24 个场景索引最新。
- 质量：`bun run quality:report` 违规 0 条、工具健康 8/8。
- 本机 dev 环境：迁移 `0005` 已应用；`GET /healthz` 200（database=up）；`GET /openapi.yaml` 含 `RunState.queued` 且无 `run_conflict`。
- 评审：[`review.md`](review.md)，blocker 0 / decision 7 / hold 4。

## 4 关键文件

| 类型 | 位置 |
|---|---|
| 运行调度实现 | [`run-queue.ts`](../../../src/components/run/run-queue.ts)、[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md) |
| 调度器实现 | [`scheduler/dispatch.ts`](../../../src/components/scheduler/dispatch.ts)、[`scheduler/resume.ts`](../../../src/components/scheduler/resume.ts)、[`scheduler/store.ts`](../../../src/components/scheduler/store.ts)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md) |
| 迁移 | [`0004_workspace_run_scheduling.sql`](../../../db/migrations/0004_workspace_run_scheduling.sql)、[`0005_drop_active_run_index.sql`](../../../db/migrations/0005_drop_active_run_index.sql) |
| 场景 | [`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md) |
| 需求 | [`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md) |
| UI 提案 | [`ui-proposal.md`](ui-proposal.md) |

## 5 偏差与待办

- 组件更名只覆盖组件 ID、规格目录与当前设计/架构/场景/需求引用；`src/components/run` 目录、`RunService` 等公开标识符保持；`docs/history` 与已关闭的 historical works 不改写。
- 开发库在实现过程中曾先应用 0004；按只追加迁移纪律，旧索引删除放入 0005，未修改已应用的 0004。
- 回滚到依赖旧活跃 run 索引的代码前需先收敛数据并重建索引（见 [`design.md`](design.md) §10）。
- 未实现：同一工作区多个节点任务、fan-out 与按实例串行的放行策略、跨工作区迁移 run、同工作区手动调序、UI/client 展示改动。
- UI 对接提案已整理：[`ui-proposal.md`](ui-proposal.md)；当前 UI 仓库仍需按提案接入 `RunState.queued`、活动态、排队横幅与文案修正。
- `waiting_resume` 仍不自动续跑；队列调度只决定何时恢复，人工触发仍由 `resumeNode` 完成。
