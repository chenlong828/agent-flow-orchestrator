---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-29
flow: FLOW-RUN-011
scenario: SCN-0319
domain: 工作流编排
valueStream: 工作流运行
title: 运行列表耗时拆分派生
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-run-orchestrator
    path: src/components/run/queries.ts
    symbol: createQueries
  - component: CMP-run-orchestrator
    path: src/components/run/run-timing.ts
    symbol: computeRunTiming
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.13 列表/详情耗时派生（只读）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
tests:
  - role: R1
    id: TC-RUN-079
  - role: R2
    id: TC-RUN-081
  - role: R3
    id: TC-RUN-084
  - role: N1
    id: TC-RUN-087
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: listRuns
    kind: openapi-operation
---

# 运行列表耗时拆分派生

## 1 场景与价值

运行观察者只看到一个总耗时，无法判断时间耗在人工确认等待还是智能体执行，也难解释工作区排队造成的差额。`RunSummary` 通过既有时间戳只读派生 4 个整数毫秒字段：`durationMs`（总耗时）、`agentRunMs`（智能体运行）、`humanWaitMs`（人工确认/等待，含等待）、`otherWaitMs`（其余等待=差额），`RunDetail` 继承同字段。

结果：列表/详情同源展示可解释的耗时构成；进行中运行按同一响应时刻动态计算，终态取最终值；证据不足时返回 `null`（不估算、不显示 0）；由后端按当前页批量派生，额外查询数 O(1)，无逐条详情 N+1；不新增持久化/迁移/写入路径。

前置：运行已创建，`workflow_run`/`run_node`/`task`/`task_attempt` 记录由既有写入路径产生（含确认节点、执行中确认点、回退重入、超时续跑、排队与调度 requeue 等状态样本）；测试可通过受控时钟注入统一 `now` 或构造夹具/直接设置时间戳验证边界。

## 2 入口

- HTTP 读：`GET /api/v1/runs`（`API-44`）与 `GET /api/v1/runs/{id}`（`API-43`，及 `API-45`/`API-46`/`API-54` 返回的 `RunDetail`）的 `durationMs`、`agentRunMs`、`humanWaitMs`、`otherWaitMs`。
- 派生纯函数：`src/components/run/run-timing.ts#computeRunTiming`；映射：`src/components/run/store-view.ts#toRunSummary(row, initiator, timing)`。
- 批量只读查询：`src/components/run/store-run-read.ts#listRunTimingNodes`/`listRunTimingTasks`/`listRunTimingAttempts`；编排：`src/components/run/queries.ts#timingsOf`（列表/详情各只取一次 `now`）。
- 类型：`RunSummary`/`RunTiming`/`RunTimingTaskRow`/`RunTimingAttemptRow`（`src/components/run/types.ts`）。

## 3 运行序

流程定义：`FLOW-RUN-011`。

1. 总耗时 `durationMs`（必返非负整数）：`round(max(0, (state='done' ? finished_at : now) - created_at))`；终态不随响应时刻变化，进行中按本次响应统一的 `now` 动态计算。
2. 智能体运行 `agentRunMs`（整数毫秒或 `null`）：归属该 run 的 task 集合 = `task.run_id = run.id` ∪ 该 run 全部 `run_node.task_id` 锚点；按 task 的 `task_attempt`（attempt 升序）累计：已结算（`dispatched_at`/`settled_at` 均非空）加 `max(0, settled_at - dispatched_at)`；当前 attempt 且 `task.state='dispatched'` 且 `settled_at` 为空加 `max(0, now - dispatched_at)`；非当前 attempt 未结算或 `dispatched` 却无当前 attempt 行 → 证据不完整，整字段 `null`。`confirm` 节点不派发 task，不计入；非 `confirm` 节点显示执行过（`state ∈ dispatched/waiting_confirm/waiting_resume/succeeded/rejected/failed` 或 `dispatched_at`/`task_id` 非空）但无任何可归属 task → `null`；无任何执行证据（如刚创建/排队）计 `0`。多轮确认新 task、超时续跑各 attempt、回退重入各 visit 均自然累计。
3. 人工确认/等待 `humanWaitMs`（整数毫秒或 `null`）：按 `run_node` visit 归属 task（沿用按 `run_node.task_id` 锚点切分的规则），任一区间证据缺失/不可还原则整字段 `null`：
   - `confirm` 节点：忽略 `queued` 预建未到达行；`run.auto_confirm=true` 自动通过不计；否则 `wait_end = finished_at ?? (state='waiting_confirm' ? now : null)`，`wait_start = max(node.created_at, 该 run 其它节点中 finished_at ≤ wait_end 的最晚 finished_at)`，加 `max(0, wait_end - wait_start)`（修正回退重入预建 `created_at` 过早）。
   - 非 `confirm` 节点：同一 visit 按 `(created_at, id)` 排序的相邻 task 加 `max(0, next.answered_at - prev.finished_at)`（确认点续跑）；`waiting_confirm` 取最后 task 加 `max(0, now - last.finished_at)`；等待期间取消（节点 `failed` 且 `error.code='cancelled'`）加 `max(0, node.finished_at - last.finished_at)`。
   - 超时等待继续：`k = task.attempt`，`settledPrior = attempt < k 且已结算`；`settledPrior.length ≥ 2` → `null`（多次恢复早期决策不可还原）；`k ≥ 2` 且 `settledPrior.length === 1` 加 `max(0, task.answered_at - settledPrior[0].settled_at)`；节点仍 `waiting_resume` 时取最后已结算 attempt 加 `max(0, now - lastSettled.settled_at)`（若有前序恢复则两段累计）。
   - 决策后等待工作区执行位窗口（节点 `queued` 且 run `queued`）：确认点答复冻结（`pending_answer` 非空）加 `max(0, run.answered_at - last.finished_at)`；超时续跑已决策未 reopen（`task_id` 非空、`pending_answer` 空）加 `max(0, run.answered_at - 最后已结算 attempt.settled_at)`。
4. 其余等待 `otherWaitMs`（整数毫秒或 `null`）：仅当 `agentRunMs` 与 `humanWaitMs` 均非 null 时 `round(max(0, durationMs - agentRunMs - humanWaitMs))`（含工作区排队、调度/派发、客户端取任务等待等）；任一为 null 时为 `null`。所有区间先 `max(0, ...)` 处理时间戳倒挂，不出现负值。
5. 列表/详情与查询次数：列表在一次 `count(*)` + 分页查询 + 发起方批量查询之后，按当前页 `runIds` 固定追加 3 条批量查询（`run_node`、`task`（`run_id ∈ runIds ∪ 锚点 task_id`）、`task_attempt`），共 6 条；详情复用已加载 `nodes`，固定追加 2 条（`task`、`task_attempt`），共 5 条；同一响应只取一次 `now`；查询次数与页大小/行数无关，不逐条调用详情（无 N+1）。
6. 兼容与只读：新增字段为响应期只读派生，不落库、不迁移、不改写入路径；旧客户端忽略新字段；列表仍不返回完整 `intentMarkdown`；`durationMs` 必返 number，其余字段可 null；同一 run 列表与详情字段一致。

失败路径：

- 不新增错误码；数据库异常仍映射既有 `500`/`503`；旧客户端忽略新字段，旧后端缺字段时由 UI 降级（总耗时回退旧计算、其余显示占位）。
- 证据不足不估算：调度 requeue 关闭 attempt 无 `settled_at`、≥2 次已结算前序 attempt（多次超时恢复）、历史 `task.run_id` 缺失且非当前锚点、关键时间戳缺失 → 对应字段 `null`（不返回 0 或下界）；无执行证据（刚创建/排队无 task）才返回确定的 `0`。
- 只读查询不写 `workflow_run`/`run_node`/`task`/`task_attempt`，不修改运行状态、排队/调度、确认/驳回/续跑/取消/隐藏语义，也不影响既有 `API-44` 过滤/排序/分页与 `total`。
- 已知边界：终态运行若任务仍停在 `dispatched` 且未结算，当前实现仍按响应 `now` 计时（异常边缘，未静默改语义）；取消前未派发的非 `confirm` 节点会按「显示执行过但无归属 task」返回 `agentRunMs=null`。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`RunSummary` 耗时字段类型与 `RunDetail` 继承关系。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.13 列表/详情耗时派生（只读）：数据来源、公式、边界、历史限制与查询次数。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-44`/`API-43` 耗时字段口径与 `null` 语义。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.9 运行编排 DTO：`RunSummary`/`RunDetail` 字段集合。
- OpenAPI `src/components/http-gateway/openapi.yaml#listRuns` 与 `RunSummary` schema（耗时 4 字段 `integer`/`minimum: 0`，可空字段 `nullable: true`）。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-079` | 终态成功：总耗时 = 智能体 + 人工 + 其余等待，终态取最终值且不随 `now` 变化；列表与详情一致 |
| R2 | `TC-RUN-081` | 单个 `confirm` 节点等待：进行中/决策后累计人工等待；`auto_confirm=true` 不计人工等待 |
| R3 | `TC-RUN-084` | 回退重入（confirm reject）：新 visit 任务计入 `agentRunMs`，预建 `queued` 行不计人工，重入 `confirm` 的 `wait_start` 按其它已完成节点最晚 `finished_at` 修正 |
| N1 | `TC-RUN-087` | 调度 requeue 未结算 attempt → `agentRunMs=null` 且 `otherWaitMs=null`，不估算、不显示 0 |

`REQ-0115` 补充（2027-01-01）：外部可续跑中断与人工暂停等待均沿用同一 `waiting_resume` 等待公式（已结算前序 attempt 的 `settled_at` → `task.answered_at`/`now`）；人工暂停任务尚未结算/无前序 attempt 证据时 `humanWaitMs`/`otherWaitMs` 返回 `null`，不估算；≥2 次已结算前序 attempt 仍返回 `null`（既有 `REQ-0105` 限制）；`resumePrompt` 不参与耗时公式。回归断言见 `tests/components/run/run-timing.test.ts` 新增「外部中断与人工暂停等待继续沿用等待公式；暂停任务未结算期间 humanWaitMs=null」与 `tests/components/http-gateway/run-interrupt.test.ts` 计时字段回归。

补充用例（同文件，均通过）：`TC-RUN-080`（进行中 `running`：`now` 动态、同一响应统一 `now`、时钟前进增长）、`TC-RUN-082`（执行中确认点等待/决策后续跑新 task/多轮不重复/等待中取消）、`TC-RUN-083`（执行中确认点 reject 续跑还原人工等待）、`TC-RUN-085`（超时等待继续：等待中/恢复后两 attempt 累计/二次恢复 `humanWaitMs=null`）、`TC-RUN-086`（排队无 task → `agentRunMs=0`；确认点决策后工作区忙排队人工等待截止 `answered_at`）、`TC-RUN-088`（历史节点执行过但无归属 task → `agentRunMs=null`；无执行证据 → `agentRunMs=0`）、`TC-RUN-089`（列表/详情耗时按页批量查询，额外查询数与页大小无关，列表 6 条/详情 5 条，无 N+1）。

测试落点：`tests/components/http-gateway/run-list-timing.test.ts`（`TC-RUN-079`–`089`，11 条）与 `tests/components/run/run-timing.test.ts`（10 条纯函数单测：倒挂/负值 clamp、confirm 重入起点、多轮确认点、超时多阶段、requeue、缺失锚点、queued 决策窗口、同 visit 多 task、`otherWaitMs` 下限 0 等）；查询计数与回归在 `run-list-filters.test.ts`（`TC-RUN-078`）及既有运行列表/队列测试；2026-12-29 T3 实跑：timing 11 条、纯函数 10 条通过，全量 `636 pass / 1 skip / 0 fail`。

## 6 覆盖边界

- 不覆盖 UI 的耗时标签/占位/tooltip/进行中刷新展示，由 `agent-flow-ui` 的 `SCN-0039` 与 `CMP-instances`/`CMP-run-data` 覆盖。
- 不覆盖持久化耗时聚合/事件表、历史数据回填或对多次超时恢复（≥2 已结算前序 attempt）/requeue/历史 task 归属缺失的恢复（`REQ-0105-OQ3`，当前返回 `null`）。
- 不覆盖调度器 requeue 修复、取消运行中未结算 task 的终态截断（见已知边界）、运行状态机/调度/执行面语义变更。
- 不覆盖按耗时/时间字段排序或过滤、导出、推送；不新增端点/API 编号/DB 迁移/索引/缓存。
- 不覆盖 `run-timing` 公式变更或多次恢复证据不足限制的放宽（`REQ-0115` 保持既有公式与 `null` 口径，登记于根 `docs/plan/risks.md`/`REQ-0105-OQ3`）。
