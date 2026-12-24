---
layer: works
module: global
status: closed
updated: 2026-12-24
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 工序：计划任务（定时触发器驱动工作流运行）

## 1 需求与背景

用户提出新功能：触发器和任务管理分离，第一个触发器为定时器；计划任务按工作流 ID 与预设 intent 执行，支持常见宏；可以查看计划任务实际触发的运行及结果；人工节点默认等待人的答复，不阻塞其他调度。

需求见 [`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)。设计见 [`design.md`](design.md)。场景见 [`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| 新增 `CMP-trigger` 与 `CMP-schedule-task` 两个组件；触发器与计划任务分别管理 | 其他触发器类型、触发器级手动触发 |
| 结构化定时周期：一次性、每天、每周、每两周、每月；时区、错过跳过 | 自动补跑、错过记录、按月缺日顺延 |
| 计划任务固定绑定工作流、Harness、工作区路径与 intent 模板；四个宏 | 搜索、批量操作、UI、鉴权、多租户 |
| 自动触发留下执行记录并启动运行，固定 `autoConfirm=false`；每次触发都新建 run | 自动确认开关、按上一轮运行跳过的并发策略 |
| 运行结果只从 run 读取；工作流、Harness、触发器删除保护 | 运行结果副本、计划任务执行历史清理策略 |
| 单个计划任务的手动兜底执行，可选宏时间，不写执行记录 | 手动执行记录、`run.start` 幂等键、client 执行面协议改动 |

## 3 定级与门禁

**P1**：新增两个组件及其依赖边，新增跨组件触发事实契约、`scheduled_task` 引用类型和计划任务引用读取端口，新增四张表与对外 REST 端点，并把计划任务接入运行启动。按 `arch-design-spec`，人需参与模块切分与契约确认，设计冻结后才编码。

需求范围、组件切分与关键行为已由用户逐项确认；2026-12-24 用户指令实现，`T-SCH-02` 已完成，后续迁移、代码、测试与评审均已落地。

## 4 验收标准

1. 触发器与计划任务可分别创建、查询、更新、启停、删除；一个触发器绑定多个任务，一个任务只绑定一个触发器；名称与修订号并发语义正确。
2. 五种结构化周期按时区计算下一次触发；停机错过跳过；一次性触发完成；每月缺日跳过；停用后不再产生新触发事实。
3. 触发事实持久化且唯一；计划任务为每个启用绑定任务留下执行记录，以 `autoConfirm=false` 启动运行；每次触发新建 run，人工等待不阻塞后续运行。
4. 手动执行立即启动并支持宏时间，不写执行记录、不改定时规则；执行记录返回 `runId`，实际结果从 run 读取。
5. 计划任务引用工作流、Harness、触发器时阻止删除；停用不解除引用；删除任务不取消已启动运行。
6. `SCN-0314` 与 `SCN-0315` 的 3 正 1 反及补充用例通过；`bun run check` 通过；`bun run quality:report` 无新增违规；服务重启后 `/healthz` 与 `/openapi.yaml` 已包含新端点。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-SCH-01` | design | global | 需求、两张场景、P1 设计、引用方案与风险 | 完成（2026-12-23） |
| `T-SCH-02` | review | global | P1 人工确认：组件边界、契约、表结构、失败语义 | 完成（2026-12-24，用户指令实现） |
| `T-SCH-03` | change | platform | 迁移 `0006_scheduled_tasks.sql`：四张表、唯一约束、外键与索引 | 完成（2026-12-24） |
| `T-SCH-04` | change | kernel | `Reference` 增加 `scheduled_task`；新增 `ScheduledTaskReferenceReader` 端口 | 完成（2026-12-24） |
| `T-SCH-05` | change | trigger | 触发器服务、周期计算、定时循环、触发事实、启动跳过、删除引用检查 | 完成（2026-12-24） |
| `T-SCH-06` | change | schedule-task | 计划任务服务、宏渲染、触发消费、执行记录、启动与恢复、手动执行、引用读取 | 完成（2026-12-24） |
| `T-SCH-07` | change | http-gateway | `API-71`～`API-84`、DTO、OpenAPI、错误映射、业务端点计数 90 | 完成（2026-12-24） |
| `T-SCH-08` | verify | global | 两场景 3+1、组件/HTTP/架构/迁移测试、影响场景检查、全量检查 | 完成（2026-12-24） |
| `T-SCH-09` | review | global | P1 最终确认记录、评审、结果与文档收口 | 完成（2026-12-24） |

## 6 装载清单

- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md) 与需求澄清记录。
- 设计：[`design.md`](design.md)。
- 场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。
- 现状规格：[`architecture.md`](../../design/architecture.md)、[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md)、[`workflow/spec.md`](../../design/components/workflow/spec.md)、[`harness/spec.md`](../../design/components/harness/spec.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)。
- 复用场景与约束：[`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)、[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)。
- 迁移与代码落点：`db/migrations/0006_scheduled_tasks.sql`、`src/components/trigger/`、`src/components/schedule-task/`、`src/components/http-gateway/routes/schedule-resource.ts`、`tests/components/http-gateway/schedule*.test.ts`、`tests/components/trigger/recurrence.test.ts`、`tests/helpers/`。
- 风险登记：[`docs/plan/risks.md`](../../plan/risks.md) `R-008`。

## 7 确认记录

- 2026-12-23 需求澄清：固定 Harness 与工作区；错过触发跳过并保留手动兜底；上一轮运行未结束仍新建运行；手动执行只用于宏渲染、不写记录；触发器与任务一对一/一对多绑定；结构化周期；两个新组件；四个宏；不提供自动确认开关；不增加 `run.start` 幂等键。见 `REQ-0013` §6。
- 2026-12-23 P1 设计文档已落，当时待用户回签 `T-SCH-02`；2026-12-24 用户指令“实现这个需求”，按设计完成迁移、代码、测试与评审。确认记录见 [`review.md`](review.md)，验证记录见 [`result.md`](result.md)。
