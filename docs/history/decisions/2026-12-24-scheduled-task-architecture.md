---
layer: history
module: global
status: frozen
updated: 2026-12-24
---

# 决策：计划任务拆成触发器与计划任务两个组件，启动不做幂等承诺

## 背景

用户提出计划任务需求：触发器和任务管理分离，第一个触发器为定时器；计划任务按工作流 ID 与预设 intent 执行并支持宏；可以查看计划任务实际触发的运行及结果；人工节点默认等待，不阻塞其他调度。需求与范围见 [`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)。

核心边界：定时规则和“执行什么”不是同一变化轴；现有运行编排已经负责工作区队列、人工等待、确认与结果，计划任务不应再建一套执行状态机或等待运行完成。

## 决策

1. **两个新组件**：`CMP-trigger` 只负责触发器定义、结构化周期、下一次触发时间与持久触发事实；`CMP-schedule-task` 负责计划任务、宏渲染、触发事实消费、启动运行与触发执行记录。一个触发器绑定多个计划任务，一个任务只绑定一个触发器；执行目标固定 `workflowId` + `harnessId` + `workspacePath`。
2. **触发事实交接**：触发器在到期时写入持久触发事实（唯一 `(trigger_id, scheduled_for)`）并推进下一次时间；计划任务通过 `listPendingOccurrences` / `markOccurrenceProcessed` 消费事实。触发器不知道工作流、计划任务和运行，未来触发器类型可复用同一事实交接。
3. **计划任务与运行的边界**：每个启用的绑定任务有一条 `scheduled_execution`，记录启动请求快照、启动状态、错误与 `runId`；`autoConfirm` 固定为 false；每次触发新建 run，不检查上一轮运行是否排队或等待人工。运行排队、人工等待、结果仍由 `CMP-run-orchestrator` 拥有，计划任务不复制运行状态与结果。
4. **错过与手动执行**：服务停机期间错过的触发不补；触发器的 `nextFireAt` 在启动、启用和配置更新时按当前时间重算。单个计划任务可手动立即执行，可选 `macroTime` 只用于日期时间宏；手动执行不写计划任务侧记录、不改定时规则，停用状态也不阻止手动执行。
5. **启动可靠性**：不给 `run.start` 增加幂等键（用户选择）。自动执行先落记录再启动；`starting` 记录的恢复最多再尝试一次，仍无法确认则记 `failed(start_unknown)`。崩溃窗口可能重复创建运行或留下脱链运行，接受此风险并提供手动执行兜底；登记为风险 `R-008`。
6. **引用与数据**：计划任务引用触发器、工作流与 Harness；新增 `ScheduledTaskReferenceReader` 端口和 `scheduled_task` 引用类型，启停任务都算引用，各资源删除前检查。`trigger_definition` / `trigger_occurrence` 归触发器，`scheduled_task` / `scheduled_execution` 归计划任务；运行表仍归运行编排。
7. **宏与 DTO**：intent 模板支持 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}`；未识别的 `{{...}}` 原样保留。计划任务列表不返回完整模板；创建/更新/启停返回 `{id,revision}`，`If-Match` 用于更新、删除、启停；自动调度推进不递增 revision。

## 被否决的方案

- **只建一个 `CMP-schedule` 组件**：触发器无法独立复用，未来其他消费方需要再拆；用户选择两个组件。
- **把触发器与计划任务并入 `CMP-run-orchestrator`**：把时间规则和计划任务管理混入单次运行状态机；计划任务会理解运行状态并形成第二套队列。
- **触发器直接调用 run.start**：触发器需要理解工作流、计划任务和运行，违背两个组件的边界；故障恢复与计划任务侧记录也难落地。
- **触发器在内存中回调计划任务**：重启会丢触发，仍需持久事实；等于再补一层持久化。
- **为 run.start 增加启动幂等键**：能关闭重复启动窗口，但需要修改运行组件内部契约和表结构；用户选择接受风险，本轮不做。
- **自动补跑错过触发**：与用户选择相反；会自动堆积历史 run，手动兜底足够。
- **给计划任务配置 autoConfirm 开关**：用户明确选择固定等待人工；本轮不增加开关。
- **手动执行也写计划任务执行记录、按历史错过时刻补跑**：用户要求更简单的手动兜底；本轮不做。

## 后果与回滚

- 触发事实与计划任务执行记录没有清理策略，按需求只向前保留；后续需要数据保留或清理时另立设计。
- 两个新组件扩大 `http-gateway` 的组件扇出与 import 数，质量报告相应指标为 WARN；违规为 0，工具健康 8/8。
- 计划任务数据依赖新迁移 `0006_scheduled_tasks.sql`，只向前；回退本功能需要删除新表和对应代码，运行编排不受影响。
- 定时规则采用 Temporal 的 IANA 时区语义；升级 Bun 时需回归周期计算。`tsconfig` 显式加入 `ESNext.Temporal` lib。
- 计划任务对工作流、Harness 的删除保护改变了既有删除错误：有任务引用时返回 409 `referenced`，引用类型为 `scheduled_task`。UI 需要能展示该引用类型。
- 运行结果只在 run；计划任务页面应通过执行记录的 `runId` 跳转运行详情，不能假设计划任务侧有结果副本。

## 落点

- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)
- 设计：[`design.md`](../../works/2026-12-23-scheduled-tasks/design.md)
- 组件规格：[`CMP-trigger`](../../design/components/trigger/spec.md)、[`CMP-schedule-task`](../../design/components/schedule-task/spec.md)
- 架构与共享契约：[`architecture.md`](../../design/architecture.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)
- 迁移：[`0006_scheduled_tasks.sql`](../../../db/migrations/0006_scheduled_tasks.sql)
- 风险：[`R-008`](../../plan/risks.md)
- 验证：[`result.md`](../../works/2026-12-23-scheduled-tasks/result.md)
