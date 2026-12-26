---
layer: works
module: global
status: closed
updated: 2026-12-26
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 设计：预定义任务与可扩展触发器（2026-12-26 模型修订）

> 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)。本文件记录当前生效的方案。2026-12-24 的“计划任务带 triggerId”方案已被用户 2026-12-26 的纠正取代；历史见 Git 与决策记录 [`2026-12-24-scheduled-task-architecture.md`](../../history/decisions/2026-12-24-scheduled-task-architecture.md)。
> 关联场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。

## 1 目标与确认后的模型

用户 2026-12-26 纠正：当前“计划任务”要改成**预定义任务**；在**触发器**中选择预定义任务，并在触发器设置中绑定和启停；未来可能有多种触发器，是外部对接的功能扩展点。用户确认：

- 周期归**触发器**；预定义任务只存 `workflowId`、`harnessId`、`workspacePath`、`intentTemplate`。
- 预定义任务**可跨触发器复用**；一个触发器可绑定多个预定义任务。
- 绑定项只保存对预定义任务的**引用与启停**，不覆盖任务字段。
- 直接改后端；本特性尚未通过人工验收，不写兼容迁移。

因此本方案把 2026-12-24 的 `scheduled_task` 拆为：

- `predefined_task`：可复用任务定义。
- `trigger_task`：触发器内的绑定项，含 `trigger_id`、`predefined_task_id`、`enabled`、`revision` 与审计。
- `trigger_execution`：一次自动触发的启动记录，含绑定/触发器/预定义任务引用、触发时刻快照和执行状态。

不改变的部分：五种定时周期与 IANA 时区、错过跳过、`autoConfirm=false`、每次触发新建 run、人工等待由运行队列处理、四个 intent 宏、手动执行不写记录、`run.start` 无幂等键、`R-008` 接受。

## 2 组件与数据所有权

仍在两个组件内完成，不新增组件：

| 组件 | 拥有的数据 | 负责 | 依赖 |
|---|---|---|---|
| `CMP-trigger` | `trigger_definition`、`trigger_occurrence` | 定义与周期、触发事实、定时循环、触发事实的持久化 | `platform`、`kernel`（`PredefinedTaskReferenceReader` 端口） |
| `CMP-predefined-task` | `predefined_task`、`trigger_task`、`trigger_execution` | 预定义任务、跨触发器绑定、绑定启停、触发事实消费、宏渲染、启动与执行记录、手动执行 | `trigger`、`run`、`workflow`（读）、`harness`（读）、`platform`、`kernel` |

- 原 `CMP-schedule-task` 组件改名为 `CMP-predefined-task`；代码与规格目录同步改名。
- 两个组件仍只通过触发事实和公开读写契约交接。`trigger_task` 归预定义任务组件写，触发器只在删除保护时通过 `PredefinedTaskReferenceReader.active("trigger", id)` 读取。
- `PredefinedTaskReferenceReader`：`workflow`/`harness` 返回引用它的预定义任务；`trigger` 返回该触发器内的绑定任务。预定义任务删除另查自己的绑定，返回 `type=trigger` 的引用。
- `Reference.type` 取代 `scheduled_task` 为 `predefined_task`，并新增 `trigger`（仅预定义任务删除引用）。
- 后台异常仍通过组合根注入的 `onError` 上报，组件不直接写日志；`tick()` 公开给测试，单飞。

## 3 表与重要不变量

迁移 `0006_predefined_tasks.sql` 在本次直接重写，不保留旧 `scheduled_task`/`scheduled_execution`：

- `predefined_task`：`id`、`name`（小写唯一）、`workflow_id`、`harness_id`、`workspace_path`、`intent_template`、`revision`、审计。**无** `trigger_id`、`enabled`。`workflow_id`/`harness_id` 是限制删除外键。
- `trigger_task`：`id`、`trigger_id`、`predefined_task_id`、`enabled`、`revision`、审计；`(trigger_id, predefined_task_id)` 唯一；两条 FK 为限制删除。绑定只保存引用与启停。
- `trigger_execution`：`id`、`trigger_task_id`（级联删除）、`trigger_id`、`predefined_task_id`、`trigger_occurrence_id`、`scheduled_for`、工作流/Harness/工作区/intent 快照、`state`、`attempts`、`run_id`、`error`、时间字段。唯一 `(trigger_task_id, trigger_occurrence_id)`。
- `trigger_definition.type` 保留通用文本列（本期 API 只接受 `timer`）；`type` + `config` 是未来触发器类型扩展点，预定义任务与绑定不出现 timer 专属字段。
- 删除规则：绑定存在时不能删触发器或预定义任务；预定义任务存在时工作流/Harness 不能删；删除绑定级联删除该绑定的执行记录，不删除任务/触发器、不取消已启动 run。
- 预定义任务编辑不改变已有执行记录快照，也不递增绑定 revision；之后处理的触发事实使用新定义。

## 4 API 与 UI 信息架构

- 触发器保持 `API-71`–`API-76`。
- 预定义任务：`API-77`–`API-81`（创建/列表/详情/更新/删除），路径 `/predefined-tasks`。
- 触发器任务绑定：`API-82`–`API-85`（列表/创建/启停/解绑）；列表、创建挂在 `/triggers/{id}/tasks`，启停、解绑按绑定 ID `/trigger-tasks/{id}/enabled`、`/trigger-tasks/{id}`。
- 手动执行与执行记录：`API-86` `POST /trigger-tasks/{id}/execute`、`API-87` `GET /trigger-tasks/{id}/executions`。
- 删除旧的 `/scheduled-tasks` 端点与 `ScheduledTask*` schema；新增 `PredefinedTask*`、`TriggerTask*`、`TriggerExecution*` 与 `ResourceMutationResult`。
- 写入返回 `{id,revision}`；读取用 GET。创建和手动执行不需要 `If-Match`；其余更新/启停/删除用各对象自己的 revision 的 `If-Match`。
- 预定义任务列表要联查名称/筛选；触发器绑定列表按 `predefinedTaskId` 与预定义任务联查展示。绑定项没有名字和内容。
- UI 的“计划任务”一级页改为“预定义任务”；触发器详情里新增“已绑定任务”（选择预定义任务、逐项启停/解绑、立即执行、查看执行记录）。详情与字段见 [`ui-handoff.md`](ui-handoff.md)。

## 5 触发与执行

1. `CMP-trigger` 到期产生一条 `trigger_occurrence`（同一触发器同一时刻唯一），推进 `next_fire_at`。
2. `CMP-predefined-task` 消费事实：取该触发器内 `enabled` 的绑定，逐个建立 `trigger_execution` 快照并标记事实已消费；没有启用绑定也标记完成。重复消费因唯一键不重复建档。
3. 启动阶段：`pending` 抢占为 `starting`、`attempts+1`；`run.start({autoConfirm:false})` 成功写 `started` 与 `runId`，校验/启动失败写 `failed` 与错误。恢复时 `starting && attempts<2` 重试一次；`attempts>=2` 记 `failed(start_unknown)`。不承诺恰好一次（`R-008`）。
4. 执行记录只表示启动状态，`started` 不代表运行完成；最终状态和结果从 `runId` 对应运行读取。有人工等待时运行进入 `waiting_confirm`/`waiting_resume`，释放工作区执行位；下一次触发仍新建 run。
5. 手动执行从 `trigger_task` 发起，立即启动，`macroTime` 只影响宏、不延迟；绑定或触发器停用也可执行；不写 `trigger_execution`，失败沿用 `run.start` 错误。
6. 预定义任务模板只替换 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}`；自动触发用触发时刻与出现事实的时区快照，手动用 `macroTime`/当前时间与触发器当前时区；其余 `{{...}}` 保留。
7. `autoConfirm` 固定 false，不提供开关；每次触发不按上一轮运行状态判断。

## 6 引用与删除

- 触发器删除：仍有任意绑定（启用或停用）时 `409 referenced`，`references[].type=predefined_task`。
- 预定义任务删除：仍有任意绑定（启用或停用）时 `409 referenced`，`references[].type=trigger`。
- 工作流/Harness 删除：仍有预定义任务引用（无论是否已经绑定到触发器）时 `409 referenced`，`references[].type=predefined_task`。
- 删除绑定级联删 `trigger_execution`；不取消该绑定已启动运行。触发器和预定义任务不删除运行。
- 停用绑定不解引用；已建档的 `pending`/`starting` 执行仍可启动（旧记录已存在），未来触发不再为该绑定建档。

## 7 迁移与开发库处理

- 用户明确：直接改后端，不写兼容迁移（本特性未通过人工验收）。
- 用新模型重写 `0006_predefined_tasks.sql`，删除旧 `scheduled_task`/`scheduled_execution` 表；不再保留旧 `/scheduled-tasks` API。
- 2026-12-26 确认开发库中旧特性四表均为空（0 行），只清理这四张特性表和迁移记录后重跑 `0006`；不删除工作流、Harness 和其他业务数据。
- 重写迁移后重启 dev 服务并验证 `/healthz` 与 `/openapi.yaml`；如迁移 checksum 校验报错，先确认是旧特性迁移记录，再执行上述开发库清理。

## 8 验证

- `tests/components/http-gateway/predefined-task.test.ts`：`SCN-0314` 的 `TC-SCH-001`～`004`、补充 `009`，覆盖周期、预定义任务 CRUD、跨触发器复用、绑定启停、引用保护与错误。
- `tests/components/http-gateway/trigger-task-execution.test.ts`：`SCN-0315` 的 `TC-SCH-005`～`008`、补充 `010`/`011`，覆盖多绑定、宏、人工等待、手动、错过、恢复、重复消费、跨触发器复用。
- `tests/components/trigger/recurrence.test.ts`：周期计算。
- `tests/db/schema.test.ts`：27 张表、6 个迁移、新表约束与 FK；`tests/components/platform/db.test.ts`：迁移文件名与跳过。
- `tests/architecture.test.ts`：组件名 `predefined-task` 与允许依赖。
- `tests/components/http-gateway/openapi.test.ts` / `openapi-fields.test.ts`：94 operation、68 path、135 schema、`x-api-count=93`、请求字段。
- 完整 `bun run check`、`bun run quality:report`、`docs:check` 以及在 3101 的 `healthz`/`openapi.yaml`；最终计数见 [`result.md`](result.md)。

## 9 决策、取舍与待定

- 采纳：两组件、预定义任务独立、触发器任务绑定、绑定只引用与启停、周期归触发器、`type`+`config` 类型扩展点、直接重写 0006。
- 拒绝：预定义任务保存 `triggerId`；绑定时覆盖 intent/工作区；每个绑定单独定义周期；仅改 UI 不改模型；新增兼容迁移保留旧表/旧 API。
- 保留：`run.start` 无幂等键（`R-008`）；错过不补；每次触发新建 run，不按上一轮状态跳过；`autoConfirm` 固定 false；执行记录不复制运行结果；无执行/触发事实清理策略；不实现 timer 以外类型。
- 待定：预定义任务反查绑定的接口（当前删除冲突才返回 `trigger` 引用）、绑定列表内联任务名称、批量绑定 UI、其他触发器类型的认证与触发事实契约。
