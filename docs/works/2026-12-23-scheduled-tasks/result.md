---
layer: works
module: global
status: closed
updated: 2026-12-25
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 结果：计划任务（定时触发器驱动工作流运行）

## 1 需求

- 需求卡：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 设计：[`design.md`](design.md)
- 用户 2026-12-23 逐项确认需求与关键行为；2026-12-24 指令“实现这个需求”，按已确认设计实施。

## 2 完成内容

| 范围 | 结果 |
|---|---|
| 触发器 | 新增 `CMP-trigger`：五种结构化周期（一次性/每天/每周/每两周/每月）、IANA 时区、下一次时间、启停、启动跳过错过、持久触发事实与定时循环 |
| 计划任务 | 新增 `CMP-schedule-task`：触发器绑定、工作流/Harness/工作区/intent 模板、四个宏、触发消费、执行记录与运行启动 |
| 运行衔接 | 自动触发固定 `autoConfirm=false`，每次触发新建 run，不检查上一轮运行状态；人工等待继续复用运行队列；结果只从 run 读取 |
| 手动执行 | `API-83` 立即启动，可选宏时间；不写计划任务侧记录、不改定时规则、停用状态可执行；运行结果通过 `runId` 查看 |
| 执行记录 | `API-84` 返回计划任务自动触发记录、启动状态、错误与 `runId`；唯一 `(task, occurrence)` 防止重复建档；启动中恢复最多再试一次 |
| 引用保护 | 新增 `scheduled_task` 引用类型与 `ScheduledTaskReferenceReader`；工作流/Harness/触发器被任务引用时阻止删除，启停均算引用 |
| 契约与文档 | `API-71`–`API-84`、OpenAPI 90 个业务端点、两个组件规格、架构与 HTTP 规格同步；迁移 `0006_scheduled_tasks.sql` 四张新表 |

## 3 验证

- 新场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md) 与 [`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md) 均为 `verified`，3 正 1 反与补充用例通过；`T-SCH-08`。
- 测试：`TC-SCH-001`～`TC-SCH-011`（`TC-SCH-009`～`TC-SCH-011` 为补充）通过；周期单测通过；HTTP/架构/迁移/平台测试通过。
- 全量：`bun run check` 通过；类型检查通过；`bun test` 为 564 pass / 1 skip / 0 fail（67 个文件、5942 expect）；`docs:check` 28 个场景索引最新。
- 质量：`bun run quality:report` 违规 0 条、工具健康 8/8；当前 8 项 WARN 为结构性指标（详见 `review.md`），不影响本次违规门禁。
- 本机 dev 环境：`GET /healthz` 200（database=up）；`GET /openapi.yaml` 返回 200、`x-api-count: 90`、含 `API-71`–`API-84`（`createTrigger`、`executeScheduledTask`、`listScheduledTaskExecutions` 等）；`GET /api/v1/triggers` 返回 200 空列表。
- 评审：[`review.md`](review.md)，blocker 0 / decision 8 / hold 4。

## 4 关键文件

| 类型 | 位置 |
|---|---|
| 触发器 | [`trigger/service.ts`](../../../src/components/trigger/service.ts)、[`recurrence.ts`](../../../src/components/trigger/recurrence.ts)、[`trigger/store.ts`](../../../src/components/trigger/store.ts)、[`trigger/spec.md`](../../design/components/trigger/spec.md) |
| 计划任务 | [`schedule-task/service.ts`](../../../src/components/schedule-task/service.ts)、[`worker.ts`](../../../src/components/schedule-task/worker.ts)、[`store.ts`](../../../src/components/schedule-task/store.ts)、[`schedule-task/spec.md`](../../design/components/schedule-task/spec.md) |
| 共享契约 | [`kernel/ports.ts`](../../../src/core/kernel/ports.ts)、[`kernel/spec.md`](../../design/components/kernel/spec.md) |
| HTTP 与 OpenAPI | [`routes/schedule-resource.ts`](../../../src/components/http-gateway/routes/schedule-resource.ts)、[`routes/schedule-write.ts`](../../../src/components/http-gateway/routes/schedule-write.ts)、[`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) |
| 迁移 | [`0006_scheduled_tasks.sql`](../../../db/migrations/0006_scheduled_tasks.sql) |
| 场景 | [`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md) |
| 需求与决策 | [`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)、[`决策记录`](../../history/decisions/2026-12-24-scheduled-task-architecture.md) |
| UI 交接 | [`ui-handoff.md`](ui-handoff.md)：页面入口、表单与宏、`If-Match`、执行记录、引用/删除与 UI 验收清单 |

## 5 偏差与待办

- 实现按已确认方案落地；相对设计补充了后台循环 `onError` 注入与公开 `tick()`，用于组合根上报异常、测试和恢复；组件规格已登记。
- 用户选择不增加 `run.start` 幂等键；崩溃窗口可能重复启动或留下脱链运行，登记为风险 `R-008`，并以手动执行兜底。
- 触发事实与计划任务执行记录不做清理/保留策略；其他触发器类型、UI 接入与列表内直接展示结果不在本期。
- 名称、修订号与 `If-Match` 等设计默认已落地；`revision` 只随管理写入递增，自动调度推进不递增。
- 本次没有改 UI/client 仓库，也没有改 `run.start`、运行执行面协议或运行队列语义。
- 实现过程中发现并处理了并发提交 `978f4c3`（`REQ-0014` 运行列表过滤）带来的同文件改动；其测试与改动保留，未与本次需求混写。
- UI 接入交接见 [`ui-handoff.md`](ui-handoff.md)；本仓库未修改 UI 或 BFF。
