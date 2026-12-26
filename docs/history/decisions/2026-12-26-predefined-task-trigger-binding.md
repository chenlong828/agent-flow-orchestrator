---
layer: history
module: global
status: frozen
updated: 2026-12-26
---

# 决策：预定义任务可跨触发器复用，触发器内维护绑定

## 背景

2026-12-24 的首版实现把“计划任务”做成同时含任务定义（workflow、Harness、工作区、intent）和 `triggerId` 的实体，意味着一个任务只能绑定一个触发器。用户 2026-12-26 指出界面逻辑设置错误：当前“计划任务”应改为**预定义任务**，在**触发器**中选择并绑定；未来可能有多种触发器，是外部对接的功能扩展点。

用户确认：周期归触发器；预定义任务可跨触发器复用；触发器内可绑定多个预定义任务；绑定只保存引用与启停，不覆盖字段；直接改后端，不写兼容迁移（人工验收未通过）。

## 决策

1. **预定义任务只存定义**：`predefined_task` 含 `name`、`workflow_id`、`harness_id`、`workspace_path`、`intent_template`、`revision`、审计；没有 `triggerId`、`enabled` 或 `autoConfirm`。一个预定义任务可被多个触发器绑定。
2. **周期与绑定分离**：`trigger_definition` 继续拥有周期与下一次触发时间；新增 `trigger_task` 表示触发器内的绑定，含 `trigger_id`、`predefined_task_id`、`enabled`、`revision` 与审计；`(trigger_id, predefined_task_id)` 唯一。绑定不覆盖任何任务字段。
3. **执行记录按绑定**：`trigger_execution` 保存绑定/触发器/预定义任务引用与当次快照，唯一 `(trigger_task_id, trigger_occurrence_id)`。`started` 只表示运行已创建，结果仍只读 run。手动执行、执行记录查询都按触发器任务绑定（`API-86`/`API-87`），手动执行不写记录。
4. **触发器类型是扩展点**：`trigger_definition.type` 不再用数据库枚举限定为 timer，`type` + `config` 是未来触发器类型的扩展点；服务本期仍只接受 timer。预定义任务与绑定不包含 timer 专用字段。
5. **删除保护按新来源**：工作流/Harness 被预定义任务引用（类型 `predefined_task`）时不可删；触发器存在绑定、预定义任务存在绑定时分别不可删（前者引用 `predefined_task`，后者引用 `trigger`）；停用绑定仍算引用。`Reference.type` 移除 `scheduled_task`，加入 `predefined_task` 与 `trigger`。
6. **不复用旧模型/不迁移**：本特性未通过人工验收，按用户指示直接重写 `0006_predefined_tasks.sql`，移除旧 `scheduled_task`/`scheduled_execution` 与旧 `/scheduled-tasks` API。开发库旧特性四表确认 0 行后清理，其他数据不删。
7. **不改变的部分**：`autoConfirm=false` 固定；每次触发新建 run，不按上一轮运行状态判断；停机错过不补；`run.start` 无幂等键，风险 `R-008` 继续接受；运行结果不复制到执行记录。

## 被否决的方案

- **只改 UI 文案、后端保留 `triggerId`**：无法实现跨触发器复用，绑定关系与 `enabled` 仍混在任务定义中。
- **保留计划任务并新增预定义任务**：会留下两种任务定义来源与两条 API，旧模型仍被误用。
- **每个绑定单独定义周期**：用户确认周期归触发器；周期与绑定分离更简单，也保持触发器作为时间规则所有者。
- **绑定时覆盖 intent/工作区等字段**：会产生第二份任务定义来源；用户选择绑定只保存引用与启停。
- **为旧数据新增兼容迁移/旧 API 保留期**：人工验收未通过，且开发库旧特性表为空；用户明确不写迁移。

## 后果与回滚

- 旧 `/scheduled-tasks`、`ScheduledTask*` schema 和 `CMP-schedule-task` 名称不再存在，旧 UI 必须按新的 `predefined-tasks` / `trigger-tasks` 交接改造；这不是兼容性发布。
- 删除绑定会级联删除该绑定的执行记录；删除预定义任务前必须先解绑全部触发器。删除触发器前必须先解绑全部任务；已有运行不因这些删除取消。
- `trigger_definition.type` 数据库约束放宽为通用文本；后续新类型仍需服务校验与触发事实语义，不是自动支持的承诺。
- 开发库直接重建特性表，旧特性数据（0 行）丢弃；其他业务数据保留。

## 落点

- 组件规格：[`CMP-predefined-task`](../../design/components/predefined-task/spec.md)、[`CMP-trigger`](../../design/components/trigger/spec.md)
- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 设计：[`design.md`](../../works/2026-12-23-scheduled-tasks/design.md)
- 迁移：[`0006_predefined_tasks.sql`](../../../db/migrations/0006_predefined_tasks.sql)
- UI 交接：[`ui-handoff.md`](../../works/2026-12-23-scheduled-tasks/ui-handoff.md)
- 前置决策：[`2026-12-24-scheduled-task-architecture.md`](2026-12-24-scheduled-task-architecture.md)（绑定模型部分由本决策取代）
- 验证：[`result.md`](../../works/2026-12-23-scheduled-tasks/result.md)
