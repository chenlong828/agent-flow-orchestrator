---
layer: works
module: global
status: closed
updated: 2026-12-26
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 工序：预定义任务与可扩展触发器（计划任务调度）

## 1 需求与背景

用户提出新功能：触发器和任务管理分离；第一个触发器为定时器；计划任务按工作流 ID 与预设 intent 执行，支持常见宏；可以查看计划任务实际触发的运行及结果；人工节点默认等待人的答复，不阻塞其他调度。需求见 [`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)。场景见 [`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。

2026-12-26 用户纠正模型：当前的“计划任务”改为**预定义任务**（可复用、无触发器绑定）；在**触发器**中选择预定义任务并绑定，绑定项只保存引用与启停，不覆盖字段；周期归触发器；未来可能有多种触发器，`type` + `config` 是外部对接扩展点。用户明确要求直接改后端，不写兼容迁移（人工验收未通过）。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| 触发器定义、周期与触发事实；`type` + `config` 作为多类型触发器扩展点 | 本期只实现 timer，其他类型另立 |
| 预定义任务保存工作流、Harness、工作区路径、intent 模板；跨触发器复用 | 绑定字段覆盖、搜索、批量操作、UI、鉴权、多租户 |
| 在触发器内绑定预定义任务；绑定只引用 + 启停 + 修订 | 任务绑定多个触发器数量上限等额外约束；绑定项没有名称/内容 |
| 自动触发按启用绑定建执行记录并启动运行；固定 `autoConfirm=false`；每次触发都新建 run | 自动确认开关、按上一轮运行跳过的并发策略、自动补跑 |
| 运行结果只从 run 读取；预定义任务/绑定删除保护 | 运行结果副本、执行记录清理与保留策略 |
| 对单个触发器任务绑定手动执行，可选宏时间，不写执行记录 | 绑定侧手动执行记录、`run.start` 幂等键、client 执行面协议改动 |

## 3 定级与门禁

**P1**：改组件公共契约、数据所有权、表结构与引用类型，新增预定义任务/触发器绑定拆分，并把触发器任务绑定接入运行启动。须有人参与模块切分与契约确认。

2026-12-23 需求范围、关键行为与组件切分由用户逐项确认；2026-12-24 用户指令实现并按初始模型完成；2026-12-26 用户纠正领域模型并选择：周期归触发器、预定义任务可跨触发器复用、绑定只保存引用与启停、不覆盖任务字段、直接改后端、不写迁移。按确认后的模型重构。

## 4 验收标准

1. 预定义任务独立可创建、查询、更新、删除；不保存 `triggerId`/`enabled`；可被多个触发器绑定。
2. 触发器内可绑定多个预定义任务；绑定只保存引用、启停、修订；重复绑定被拒绝；不能覆盖 intent 等字段；解绑只影响该绑定。
3. 五种结构化周期按时区计算下一次触发；停机错过跳过；一次性触发完成；每月缺日跳过；停用后不再产生新触发事实。
4. 触发事实持久化且唯一；预定义任务组件为每个启用绑定留下执行记录，以 `autoConfirm=false` 启动运行；每次触发新建 run；人工等待不阻塞后续运行。
5. 手动执行从触发器任务绑定发起，立即启动并支持宏时间，不写执行记录、不改定时规则；执行记录返回 `runId`，实际结果从 run 读取。
6. 预定义任务引用工作流、Harness 时阻止删除；绑定阻止删除触发器与预定义任务；停用绑定仍算引用；删除绑定不取消已运行任务。
7. `SCN-0314` 与 `SCN-0315` 的 3 正 1 反与补充用例通过；用户旧接口 `/scheduled-tasks` 不再存在。
8. `bun run check` 通过；`bun run quality:report` 无违规；迁移 `0006_predefined_tasks.sql` 和测试库结构匹配；服务重启后 `/healthz` 与 `/openapi.yaml` 已包含 `API-71`–`API-87`。
9. UI 交接文档按预定义任务/触发器绑定模型重写；旧计划任务页面/触发器选择逻辑被移除。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-SCH-01` | design | global | 需求、两张场景、P1 设计、引用方案与风险 | 完成（2026-12-23） |
| `T-SCH-02` | review | global | P1 人工确认：组件边界、契约、表结构、失败语义 | 完成（2026-12-24） |
| `T-SCH-03` | change | platform | 迁移 `0006_predefined_tasks.sql`：预定义任务、绑定、执行表与约束 | 完成（2026-12-26 修订） |
| `T-SCH-04` | change | kernel | `Reference` 增加 `predefined_task`/`trigger`；`PredefinedTaskReferenceReader` 端口 | 完成（2026-12-26 修订） |
| `T-SCH-05` | change | trigger | 触发器服务、周期计算、定时循环、触发事实、启动跳过；类型列扩展点 | 完成（2026-12-26 修订） |
| `T-SCH-06` | change | predefined-task | 预定义任务、宏渲染、触发事实消费、触发器任务绑定、执行记录、启动与恢复、手动执行、引用读取 | 完成（2026-12-26 修订） |
| `T-SCH-07` | change | http-gateway | `API-77`～`API-87`、DTO、OpenAPI、错误映射 | 完成（2026-12-26 修订） |
| `T-SCH-08` | verify | global | 两场景 3+1、组件/HTTP/架构/迁移测试、全量检查 | 完成（2026-12-26 重跑） |
| `T-SCH-09` | review | global | 确认记录、评审、结果、迁移说明与文档收口 | 完成（2026-12-26 修订） |
| `T-SCH-10` | design | global | 2026-12-26 模型纠正：预定义任务可跨触发器复用，触发器内绑定仅引用与启停 | 完成（2026-12-26） |
| `T-SCH-11` | change | global | 重写 `0006`、清空开发库旧特性表、组件与 API 重构、删除旧 `/scheduled-tasks` | 完成（2026-12-26） |
| `T-SCH-12` | docs | global | 更新 REQ、组件规格、架构、场景、UI 交接与验证记录 | 完成（2026-12-26） |

## 6 装载清单

- 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md) 与 2026-12-26 澄清记录。
- 设计：[`design.md`](design.md)。
- 场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。
- 现行规格：[`architecture.md`](../../design/architecture.md)、[`trigger/spec.md`](../../design/components/trigger/spec.md)、[`predefined-task/spec.md`](../../design/components/predefined-task/spec.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`workflow/spec.md`](../../design/components/workflow/spec.md)、[`harness/spec.md`](../../design/components/harness/spec.md)。
- 复用场景与约束：[`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)、[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)。
- 代码落点：`db/migrations/0006_predefined_tasks.sql`、`src/components/trigger/`、`src/components/predefined-task/`、`src/components/http-gateway/routes/`、`tests/components/http-gateway/`。
- 风险登记：[`docs/plan/risks.md`](../../plan/risks.md) `R-008`。

## 7 确认记录

- 2026-12-23 需求澄清：固定 Harness 与工作区；错过触发跳过并保留手动兜底；上一轮运行未结束仍新建运行；手动执行只用于宏渲染、不写记录；触发器与任务绑定；结构化周期；两个新组件；四个宏；不提供自动确认开关；不增加 `run.start` 幂等键。见 `REQ-0013` §6。
- 2026-12-24 用户指令“实现这个需求”，按已确认设计完成首版实现与验证。
- 2026-12-26 用户纠正并确认：当前“计划任务”改“预定义任务”；预定义任务可跨触发器复用；周期归触发器；触发器内选择并绑定多个预定义任务；绑定只保存引用与启停、不覆盖字段；触发器 `type` + `config` 是未来多类型扩展点；直接改后端，不写迁移（人工验收未通过）。按此重构并重跑验证，确认记录见 [`review.md`](review.md)。
