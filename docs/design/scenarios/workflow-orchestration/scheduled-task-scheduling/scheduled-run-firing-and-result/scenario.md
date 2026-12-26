---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-26
flow: FLOW-SCH-002
scenario: SCN-0315
domain: 工作流编排
valueStream: 计划任务调度
title: 预定义任务触发、手动执行与结果查看
entries:
  - component: CMP-trigger
    path: src/components/trigger/service.ts
    symbol: createTriggerService
  - component: CMP-predefined-task
    path: src/components/predefined-task/service.ts
    symbol: createPredefinedTaskService
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
docs:
  - path: docs/design/components/trigger/spec.md
    heading: 4 定时规则
  - path: docs/design/components/predefined-task/spec.md
    heading: 4 触发消费与运行启动
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.3 推进规则
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.3 预定义任务与触发器任务绑定端点
tests:
  - role: R1
    id: TC-SCH-005
  - role: R2
    id: TC-SCH-006
  - role: R3
    id: TC-SCH-007
  - role: N1
    id: TC-SCH-008
externalRefs: []
---

# 预定义任务触发、手动执行与结果查看

## 1 场景与价值

定时触发器到达触发时刻后产生一条触发事实。预定义任务组件为该触发器内每个启用的任务绑定留下一条触发执行记录，按预定触发时刻与触发器时区、绑定到的预定义任务定义渲染 intent 宏，并以固定 `autoConfirm=false` 启动工作流运行。自动触发不等待运行完成，也不看上一轮运行是否仍在排队、执行或等待人工；每次触发都创建新运行，由现有工作区运行队列继续调度。同一个预定义任务被多个触发器绑定时，各绑定独立产生执行记录，不共享运行状态。

人工节点默认等待人的答复，运行进入 `waiting_confirm` 或 `waiting_resume` 时释放执行位，后续触发与同工作区其他运行照常调度。服务停机期间错过的触发跳过。每个触发器任务绑定可以查看自动触发的执行记录和 `runId`，再查看运行的实际状态与结果；手动执行该绑定会立即启动运行，可选一个只用于宏渲染的时间，不写触发执行记录。

前置：触发器、预定义任务与其任务绑定已建立；工作流、Harness 与工作区目标可用；运行编排的注册、排队、人工等待、确认与取消已存在。

## 2 入口

- HTTP：`API-86` 手动执行触发器任务绑定，`API-87` 查询绑定的触发执行记录。
- HTTP（既有）：`API-42` 启动运行、`API-43` 查看运行详情、`API-44` 列出运行、`API-46` 确认点决策、`API-54` 超时续跑。
- 领域：`CMP-trigger` 的定时循环与触发事实；`CMP-predefined-task` 的触发事实消费、宏渲染、执行记录与运行启动。
- 领域（既有）：`CMP-run-orchestrator` 的 `start` 与工作区运行队列；`CMP-scheduler` 的任务派发。

本场景由 `tests/components/http-gateway/trigger-task-execution.test.ts` 覆盖；入口、规格与测试见 frontmatter。

## 3 运行序

流程定义：`FLOW-SCH-002`。

1. 定时循环发现启用触发器到期，在同一事务中产生一条带唯一触发时刻的触发事实并推进下一次触发时间；启动时已经错过的触发不生成本次事实。
2. 预定义任务组件消费触发事实：取该触发器中启用的任务绑定，为每个绑定建立一条触发执行记录（同一绑定同一触发事实最多一条），记录触发时刻、预定义任务与执行状态；处理完成后标记触发事实已消费。没有启用绑定也标记完成。
3. 对每条待启动的执行记录，按触发时刻的时区和绑定到的预定义任务配置渲染 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}`，以 `autoConfirm=false` 调用运行启动。成功记录 `runId`；校验失败或启动错误记为失败并保存错误。
4. 运行进入既有工作区队列：没有执行位时 `queued`，有执行位时推进节点；进入 `waiting_confirm` 或 `waiting_resume` 时释放执行位。预定义任务组件不等待运行，不检查上一轮运行状态；下一次触发照常创建新的执行记录与运行。
5. 人工答复通过现有确认或续跑接口进入运行队列，按既有规则恢复。预定义任务组件不为人工等待设置超时或自动决策。
6. 手动执行从单个触发器任务绑定发起：可选传入宏时间，未传则用当前时间；立即按绑定的预定义任务配置与触发器当前时区渲染并启动运行，返回 `runId`。手动执行不写触发执行记录，不受绑定或触发器启停影响。
7. 查看结果：触发器任务绑定的执行记录只提供触发信息和 `runId`；运行实际状态、结束结果与人工确认均从运行读接口获取，不在预定义任务组件重复保存。

失败路径：

- 服务启动、重新启用或修改周期时下一次触发已经过期：跳过，不产生触发事实、不启动运行。
- 一次性触发完成：下一次时间为空，不再触发；重新启用已过期规则返回冲突，不悄悄补跑。
- 启动运行校验失败或运行组件报错：执行记录标记失败并保存错误，不伪造成功，不留下成功时间与 `runId`。
- 进程在执行记录已落库、运行尚未确认创建之间中断：执行记录保持启动中；恢复后最多再尝试一次，仍无法确认则标记失败。因为 `run.start` 无幂等键，可能重复启动一次或留下与执行记录无法关联的运行，不承诺恰好一次。
- 触发器或绑定停用：触发器停用后不再产生新触发事实，已产生的触发事实继续被消费；绑定停用后不再为它建新的执行记录，已经建档的执行继续启动；已经启动的运行不自动取消。停用不阻止手动执行。
- 人工节点等待：不自动通过、不自动拒绝、不超时取消；等待期间释放执行位，其他运行可以调度。

## 4 不可变引用

- 需求：[`REQ-0013`](../../../../../requirements/REQ-0013-scheduled-tasks.md)。
- 运行启动、队列与人工等待：[`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) 的 `start`、工作区选择、人工确认与续跑规则；[`SCN-0312`](../../workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)。
- 运行与确认端点：[`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 与 §5.9。
- 执行面派发与结果回收：[`CMP-scheduler`](../../../../components/scheduler/spec.md) 与 [`executor-http-v3`](../../../../contracts/executor-http-v3.md)；本需求不改执行面协议。
- 最外层契约以组件规格与 HTTP 网关规格为准；本场景只登记运行序、引用与测试。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-SCH-005` | 到期触发器为每个启用的任务绑定创建执行记录并启动运行；宏按预定触发时刻与时区渲染；`autoConfirm=false`；停用绑定不触发；执行记录关联 `runId` |
| R2 | `TC-SCH-006` | 上一轮运行排队、执行或等待人工期间再次触发，仍创建新运行；人工等待释放执行位；非同工作区任务可并行，预定义任务不等待运行 |
| R3 | `TC-SCH-007` | 手动执行传宏时间后立即启动并正确渲染；不写执行记录；绑定停用或触发器停用时仍可手动执行；通过 `runId` 查看结果 |
| N1 | `TC-SCH-008` | 启动时错过触发不补跑；运行启动失败记失败并保存错误；无启用绑定或停用绑定不产生多余运行 |

补充用例：`TC-SCH-010` 执行记录落库后模拟中断，恢复最多重试一次，第二次仍不能确认时记失败；不把该用例当作“恰好一次”的保证。`TC-SCH-011` 同一预定义任务被两个触发器绑定、同一触发器多绑定，重复消费同一触发事实时执行记录不重复。

测试落点：`tests/components/http-gateway/trigger-task-execution.test.ts`（`TC-SCH-005`～`TC-SCH-008`、`TC-SCH-010`、`TC-SCH-011`）。补充用例与 3 正 1 反已通过（2026-12-26）。

## 6 覆盖边界

- 不覆盖触发器、预定义任务与任务绑定的创建、查询、引用保护与删除，见 `SCN-0314`。
- 不重新覆盖现有运行的排队、人工等待、确认、续跑和取消细节，见 `SCN-0312`、`SCN-0303`。
- 不覆盖触发器类型扩展、触发执行记录清理策略、运行结果副本或预定义任务与触发器任务绑定 UI。
- 不覆盖 client 执行面协议；人为启动的运行仍按 `executor-http-v3` 执行。
