---
layer: works
module: global
status: closed
updated: 2026-12-26
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# P1 评审：预定义任务与可扩展触发器

> 评审对象：2026-12-26 模型修订实现、[`design.md`](design.md)、[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md) 与 `SCN-0314`/`SCN-0315`。
> 人工确认记录：2026-12-23 用户逐项确认原始需求；2026-12-24 用户指令“实现这个需求”；**2026-12-26 用户纠正模型并确认**：当前“计划任务”改“预定义任务”；预定义任务可跨触发器复用；周期归触发器；触发器内选择并绑定多个预定义任务；绑定只保存引用与启停、不覆盖字段；直接改后端、不写迁移（人工验收未通过）。

## 1 结论

**通过**。blocker 0；decision 8 已落实现与规格；hold 4 已写明不阻塞理由与后续去向。预定义任务/触发器任务绑定重构、场景验证、全量回归、质量报告、迁移与开发服务验证均完成。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | “计划任务”改为预定义任务：只保存 workflow、Harness、工作区路径、intent 模板；不再保存 triggerId/enabled；可被多个触发器复用 | 保留 triggerId 会让任务定义不可复用；只改文案无法修正数据模型 | [`predefined-task/spec.md`](../../design/components/predefined-task/spec.md)；`REQ-0013` §1/§4；`TC-SCH-002` |
| `D-02` | 周期归触发器；触发器内新增任务绑定，引用预定义任务并可启停；一个触发器可绑多项，同一对唯一；同一预定义任务可绑多个触发器 | 每绑定单独定义周期会和触发器的周期语义冲突；把任务绑定在任务侧会重演旧模型的不可复用问题 | [`trigger/spec.md`](../../design/components/trigger/spec.md)、predefined-task §2/§3；`TC-SCH-001`、`TC-SCH-002` |
| `D-03` | 绑定只保存引用、启停、修订与审计；不覆盖任务内容。绑定创建不接受任务字段，重复绑定返回 400 `validation_error`（`details.field=predefinedTaskId`） | 允许覆盖会产生第二份任务定义来源；静默覆盖或重复绑定会让执行记录不可解释 | predefined-task §3/§4；`TC-SCH-002`、`TC-SCH-004` |
| `D-04` | 手动执行和触发执行记录归触发器任务绑定：`API-86` / `API-87`；手动执行不写记录、绑定或触发器停用时可执行；结果通过 `runId` 查看 | 手动执行若挂在无时区的预定义任务上会缺少宏时区；把执行记录挂任务会让多触发器共用时难以区分 | predefined-task §3/§4；`TC-SCH-007`、`TC-SCH-010`；`SCN-0315` |
| `D-05` | 引用保护：工作流/Harness 按预定义任务引用（类型 `predefined_task`）；触发器与预定义任务互相按绑定阻止删除；停用绑定也算；预定义任务删除的引用类型为 `trigger` | 只靠外键会退化成 500；让旧 `scheduled_task` 类型继续存在会让删除提示与模型不一致 | kernel §3.3、workflow/harness §2、predefined-task §2/§6；`TC-SCH-003` |
| `D-06` | 触发器 `type` + `config` 保留为外部多类型触发器的扩展点；去掉数据库 `type='timer'` 固定检查，服务仍只接受 `timer`；绑定和预定义任务不含 timer 专用字段 | 预定义任务与绑定一旦绑定 timer 配置就违背扩展点；简单保留数据库枚举会导致加类型必须迁移 | trigger §2/§4、predefined-task §4；`TriggerType`/`TriggerCreate` schema；`TC-SCH-004` |
| `D-07` | 本特性未通过人工验收：直接重写迁移 `0006_predefined_tasks.sql`，删除旧 `scheduled_task`/`scheduled_execution` 表和旧 `/scheduled-tasks` API；不写兼容迁移。清空开发库旧特性四表（确认 0 行）后重跑迁移 | 新增兼容迁移会留下双模型/旧 API，UI 仍可误用；用户明确要求直接改后端、不迁移 | [`0006_predefined_tasks.sql`](../../../db/migrations/0006_predefined_tasks.sql)；`result.md` §3；`TC-SCH-004` 旧路径 404 |
| `D-08` | 不增加 `run.start` 幂等键；执行记录最多两次尝试，仍无法确认记 `failed(start_unknown)`；接受重复/脱链风险 `R-008` | 加幂等键能关闭窗口但改运行核心契约与表；用户此前选择接受风险，手动执行可兜底 | predefined-task §4；`R-008`；`TC-SCH-010` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 新模型与场景 | `tests/components/http-gateway/predefined-task.test.ts`：`TC-SCH-001`～`004`、`009` 覆盖周期、预定义任务 CRUD、跨触发器复用、绑定启停、重复绑定、字段覆盖拒绝、引用保护与 `If-Match`；`SCN-0314` verified | 通过 |
| 触发与执行 | `tests/components/http-gateway/trigger-task-execution.test.ts`：`TC-SCH-005`～`008`、`010`、`011` 覆盖启用绑定、宏、人工等待、手动执行、错过、失败、恢复与重复消费、跨触发器复用；`SCN-0315` verified | 通过 |
| 数据库 | `tests/db/schema.test.ts`：27 张表、6 个迁移、三张新表及其唯一索引/FK 删除规则；迁移 `0006_predefined_tasks.sql` | 通过 |
| 架构 | `tests/architecture.test.ts`：组件名 `predefined-task`；允许依赖 `trigger`/`run`/`workflow`/`harness`；无跨组件 store 导入、无循环 | 通过 |
| OpenAPI | `openapi.test.ts` / `openapi-fields.test.ts`：68 个 path、94 个 operation、135 个 schema、899 个 `$ref`、`x-api-count=93`；新 DTO 与字段白名单一致 | 通过 |
| 全量回归 | `bun run check`：566 pass / 1 skip / 0 fail（67 个文件、6030 expect）；类型检查通过；`docs:check` 28 个场景索引最新 | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；8 项 WARN 为结构性指标（组件扇出、import 数、表列数等） | 通过（违规 0；WARN 非阻断） |
| 本机 dev | `/healthz` 返回 200；`/openapi.yaml` 含 `x-api-count: 93` 与新路径；`/api/v1/predefined-tasks` 200；旧 `/api/v1/scheduled-tasks` 404 | 通过 |
| 迁移与旧数据 | 开发库旧特性四表（`trigger_definition`、`trigger_occurrence`、`scheduled_task`、`scheduled_execution`）确认均为 0 行；清理这四表与旧迁移记录后成功应用新 `0006_predefined_tasks.sql`；未删除工作流/Harness 等其他数据 | 通过 |
| 范围边界 | 未改 UI/client 仓库；未改 `run.start`、运行队列、执行面协议；未实现其他触发器类型 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | 启动幂等键未实现，崩溃窗口可能重复启动或留脱链 run | 用户明确接受风险；`R-008` 已登记；手动执行可兜底 | `docs/plan/risks.md`；后续另立 |
| `H-02` | 触发事实与触发执行记录无清理/保留策略 | 需求明确不做；当前规模小 | 后续保留策略设计；predefined-task §9 |
| `H-03` | 预定义任务 UI、触发器绑定 UI、`predefined_task`/`trigger` 引用展示 | UI 是独立项目；交接与接口已完整 | [`ui-handoff.md`](ui-handoff.md)；UI 项目接入 |
| `H-04` | 其他触发器类型；预定义任务反查绑定/触发器的接口、绑定数/最近执行列表 | 本期只要求 timer 与当前 UI；模型已留 `type`+`config` 扩展点和单组件边界 | 后续按 REQ 另立设计 |

## 6 合并/发布结论

本次为 P1 模型修正，按四档裁决：blocker 0，decision 8 均有落点，hold 4 已转出；可合并。
