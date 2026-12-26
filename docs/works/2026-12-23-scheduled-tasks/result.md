---
layer: works
module: global
status: closed
updated: 2026-12-26
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 结果：预定义任务与可扩展触发器（2026-12-26 模型修订）

## 1 需求

- 需求卡：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 设计：[`design.md`](design.md)
- 2026-12-23 用户逐项确认需求与关键行为；2026-12-24 指令“实现这个需求”；2026-12-26 纠正领域模型并确认直接改后端、不写兼容迁移（人工验收未通过）。

## 2 最终完成内容

| 范围 | 结果 |
|---|---|
| 预定义任务 | 新增 `predefined_task` 与 `API-77`–`API-81`：只保存名称、工作流、Harness、工作区路径、intent 模板；无 `triggerId`/`enabled`；可被多个触发器复用 |
| 触发器 | 保留 `CMP-trigger` 与 `API-71`–`API-76`：五种周期、IANA 时区、启停、跳过错过、持久触发事实；`type` + `config` 保留为多类型触发器扩展点（本期仅 timer） |
| 触发器任务绑定 | 新增 `trigger_task` 与 `API-82`–`API-85`：在触发器内选择预定义任务，绑定只存引用、启停、rev 与审计；同触发器同任务唯一；重复绑定 400；不接受字段覆盖；启停/解绑都按绑定自己的 `If-Match` |
| 触发执行 | 新增 `trigger_execution` 与 `API-87`：每个启用绑定在触发事实消费时建快照记录，按固定 `autoConfirm=false` 启动 run；`started` 只表示运行已创建；结果只读 run；`API-86` 手动执行不建档 |
| 引用保护 | 工作流/Harness 按 `predefined_task` 引用阻止删除；触发器删除由绑定阻止（`predefined_task` 引用）；预定义任务删除由绑定阻止（`trigger` 引用）；停用绑定仍算引用 |
| 契约与文档 | `API-71`–`API-87` 进入 OpenAPI（94 operation、68 path、135 schema、`x-api-count=93`）；两个组件规格、架构、场景、需求、UI 交接全部按新模型同步 |
| 迁移 | `0006_predefined_tasks.sql` 直接重写：`predefined_task`、`trigger_task`、`trigger_execution`；旧 `scheduled_task`/`scheduled_execution` 与旧 `/scheduled-tasks` API 移除 |

## 3 验证

- 新场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md) 与 [`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md) 均 `verified`，3 正 1 反与补充用例通过；`T-SCH-08`。
- HTTP 测试：`tests/components/http-gateway/predefined-task.test.ts`（`TC-SCH-001`～`004`、`009`）与 `tests/components/http-gateway/trigger-task-execution.test.ts`（`TC-SCH-005`～`008`、`010`、`011`）通过；周期单测、数据库结构、架构与 OpenAPI 字段测试通过。
- 全量：`bun run check` 通过；类型检查通过；`bun test` 为 **566 pass / 1 skip / 0 fail**（67 个文件、6030 expect）；`docs:check` 28 个场景索引最新。
- 质量：`bun run quality:report` 违规 0 条、工具健康 8/8；当前 8 项 WARN 是结构性指标（见 `review.md`）。
- 本机 dev：清空已确认为 0 行的旧特性四表与旧迁移记录后，成功应用新 `0006_predefined_tasks.sql`；`GET /healthz` 200；`GET /openapi.yaml` 含 `x-api-count: 93`、`/api/v1/predefined-tasks` 与 `/api/v1/trigger-tasks`；`GET /api/v1/predefined-tasks` 200；旧 `GET /api/v1/scheduled-tasks` 404。
- 评审：[`review.md`](review.md)，blocker 0 / decision 8 / hold 4。

## 4 关键文件

| 类型 | 位置 |
|---|---|
| 触发器 | [`trigger/service.ts`](../../../src/components/trigger/service.ts)、[`recurrence.ts`](../../../src/components/trigger/recurrence.ts)、[`trigger/spec.md`](../../design/components/trigger/spec.md) |
| 预定义任务/绑定/执行 | [`predefined-task/service.ts`](../../../src/components/predefined-task/service.ts)、[`store.ts`](../../../src/components/predefined-task/store.ts)、[`execution-store.ts`](../../../src/components/predefined-task/execution-store.ts)、[`predefined-task/spec.md`](../../design/components/predefined-task/spec.md) |
| 共享契约 | [`kernel/ports.ts`](../../../src/core/kernel/ports.ts)、[`kernel/spec.md`](../../design/components/kernel/spec.md) |
| HTTP/OpenAPI | [`routes/predefined-task.ts`](../../../src/components/http-gateway/routes/predefined-task.ts)、[`routes/trigger-task.ts`](../../../src/components/http-gateway/routes/trigger-task.ts)、[`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) |
| 迁移 | [`0006_predefined_tasks.sql`](../../../db/migrations/0006_predefined_tasks.sql) |
| 场景 | [`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md) |
| 需求与决策 | [`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)、[`2026-12-26 决策`](../../history/decisions/2026-12-26-predefined-task-trigger-binding.md) |
| UI 交接 | [`ui-handoff.md`](ui-handoff.md)：预定义任务、触发器内绑定、执行/手动入口、引用与验收清单 |

## 5 偏差与待办

- 本轮按用户 2026-12-26 纠正直接修正领域模型：旧 `scheduled_task`→预定义任务 + 触发器任务绑定，旧 `CMP-schedule-task`→`CMP-predefined-task`，旧 `/scheduled-tasks` API 全部移除。原 2026-12-24 的模型与 UI 交接已被取代，不再作为设计依据。
- 迁移 `0006` 直接重写且重命名，不提供兼容迁移；开发库旧特性四表经确认 0 行后清理重跑，未删除其他业务数据。
- 用户选择不增加 `run.start` 幂等键；`R-008` 仍接受。
- 预定义任务反查绑定/触发器、列表内嵌任务名、绑定数与最近执行列表尚未提供；当前触发器页面可按预定义任务 ID 联查名称，删除冲突给引用。
- 触发事实与触发执行记录不做清理/保留；其他触发器类型、UI 接入不在本期。
- 本仓库未改 UI/client 代码；UI 需按新交接实现“预定义任务”与“触发器内绑定”。
