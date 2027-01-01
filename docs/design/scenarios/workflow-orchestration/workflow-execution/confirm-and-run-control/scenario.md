---
layer: design
module: workflow-orchestration
status: verified
updated: 2027-01-01
flow: FLOW-RUN-003
scenario: SCN-0303
domain: 工作流编排
valueStream: 工作流运行
title: 人工确认与运行控制
entries:
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-scheduler
    path: src/components/scheduler/service.ts
    symbol: createScheduler
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4 状态机与不变量
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.6 失败与取消
  - path: docs/design/components/scheduler/spec.md
    heading: 4 状态机与不变量
tests:
  - role: R1
    id: TC-RUN-009
  - role: R2
    id: TC-RUN-010
  - role: R3
    id: TC-RUN-011
  - role: N1
    id: TC-RUN-012
externalRefs: []
---

# 人工确认与运行控制

## 1 场景与价值

流程推进到 `confirm` 节点时，服务端不创建 session、不派发任务，run 进入 `waiting_confirm`；外部通过产品 API 提交 `pass` 或 `reject`。`pass` 继续走 seq 出边，`reject` 沿该节点预设的回退边退回指定节点。启动时可通过 `autoConfirm` 让 confirm 自动通过（开发与联调期）。运行中可随时取消，取消经调度器的实例级电平信号生效。

结果：人工节点有明确的外部入口与状态；空等不占工作区执行位；停止运行由人明确选择“暂停等待恢复”（保留任务/会话进入 `waiting_resume(manual_pause)`，之后可续跑）或“彻底终止”（既有终态，不可续跑）；取消只影响目标 run，不再产生该 run 的新任务，不影响同工作区其他 run（`REQ-0115`）。

前置：run 处于 `running`；图中 `confirm` 节点有一条 seq 入边与一条 seq 出边，可带一条回退边且目标为祖先；`confirm` 不绑定专家。

## 2 入口

- HTTP：`POST /api/v1/runs/{id}/nodes/{nodeId}/decision`；`POST /api/v1/runs/{id}/cancel`（可选 JSON 体 `{mode?: "pause" | "terminate"}`，缺省/空体/`{}`=`terminate`）。
- 领域：`CMP-run-orchestrator` 的 `decide` / `cancel(runId, actor?, mode?)`；暂停经 `CMP-scheduler.pauseTasks`（事务内）按任务打取消+暂停标记，彻底终止经 `CMP-scheduler.cancelTasks` 并清暂停意图。
- 读：`GET /api/v1/runs/{id}` 返回 `waiting_confirm` 与当前节点；`waiting_resume` 时返回 `interruptKind`/`resumeCount`。

## 3 运行序

流程定义：`FLOW-RUN-003`。

1. `advance` 选中 `confirm` 节点：不建 task、不入队；`run_node(pending → waiting_confirm)`，`run(waiting_confirm)`。`confirm` 无 session，定义校验不允许其配置 `resetContextOnReentry: true`（`reset_context_not_applicable`）。
2. 若 `run.autoConfirm = true`：直接 `approved`，按 seq 出边推进；不进入等待，不落人工决策记录（审计字段记 `auto`）。
3. 否则等待外部决策：`decision = pass` → `run_node(approved)`，`run(running)`，推进 seq 后继；`decision = reject` → `run_node(rejected)`，取该节点唯一 `rollback` 边的 `to` 作为回退目标，目标 `visit+1` 重新执行；各重入节点按自身冻结快照的 `resetContextOnReentry` 独立决定：
   - 未开启（缺省/`false`）：取该目标上一轮 `run_node.session_id` 作为 `resumeSessionId` 续跑；重跑 prompt 只带 `[本次进入]`（人工驳回文案 + 意见），不拼专家块；上一轮缺 session → `failed(session_missing)`、run 失败。
   - 开启（`true`）：不传 `resumeSessionId`、以新 session 派发且不因上一轮缺 session 失败；重跑 prompt 保留 `[本次进入]`（人工驳回文案 + 意见）并重新拼 `[专家]` 块（前有空行）；结果里的新 `sessionId` 写入新 `visit` 行，旧行不变。
   回退路径上被预建的 `confirm` 行在重跑完成后再次进入时转 `waiting_confirm` 重新等待决策，不派发任务（`autoConfirm=true` 时直接 `auto` 通过）。
4. 决策幂等与状态校验：仅 `waiting_confirm` 可接受；重复提交同决策返回 `200`（幂等），已推进后再提交返回 `409 invalid_state`。
5. 彻底终止（`mode="terminate"` 或旧调用缺省/空体/`{}`）：`POST /runs/{id}/cancel` 幂等；若当前节点非终态且 `task_id` 非空（含 `dispatched`/`waiting_resume`/`queued`/`waiting_confirm`）→ `scheduler.cancelTasks([taskId])` 置取消电平并清 `pause_requested_at`（彻底终止覆盖暂停意图），直到任务结算；`run(cancelled)`，当前未终态节点 `failed(error cancelled)`，未执行节点不再推进；`done` 上重复终止 no-op 200。不得取消同工作区其他 run 的任务。
6. 人工暂停等待恢复（`mode="pause"`，仅人主动选择，系统不自动暂停；`REQ-0115`）：按状态矩阵在 run 锁 + 实例锁内单事务处理：`running`（或 `queued` 但当前节点 `dispatched`）且 `task_id` 非空 → `scheduler.pauseTasks([taskId],{tx})` + 节点/run 置 `waiting_resume`（`interrupt_kind="manual_pause"`、`error={code:"manual_pause",message:"人工暂停（<actor>）"|"人工暂停"}`、保留 `session_id`/`task_id`、`finished_at=null`），提交后 `notifyClient` 与 `scheduleInstance` 释放执行位并触发下一条 queued run；`queued` 续跑排队窗口（`task_id` 非空、`pending_answer` 空）→ 撤回为 `waiting_resume`（恢复原 `interrupt_kind`/`error`，丢弃 `resume_prompt`，续跑次数不增）；`queued` 确认答复待派发（`pending_answer` 非空）→ 退回 `waiting_confirm`（丢弃待派发答复，需重新提交）；`queued` 且 `task_id` 为空或 `created`/节点异常 → `409 invalid_state`（reason `pause_not_supported`）不改状态；`waiting_resume`/`waiting_confirm`/`done` → no-op 200 保持原状态（不覆盖原 `interrupt_kind`/确认问题）；`mode` 非法/未知字段 → `400 validation_error`。
7. 暂停竞态与迟到结果（“实际结果优先”）：暂停已置 `waiting_resume(manual_pause)` 后，任务结果到达时在 run 锁内重读节点行——`cancelled` 保持人工暂停等待（不终态化，结果带非空 `sessionId` 且节点无 session 时补写）；`timeout`/清单外部可续跑失败 + session 更新 `interrupt_kind`/`error`/`session_id`、保持等待；`succeeded` 清临时等待后按既有确认/评审/成功路径推进；其他失败或无 session 可续跑失败按实际结果终态 `failed`；暂停任务未结算前调用续跑返回 `409 task_not_resumable`，无会话暂停续跑返回 `409 session_missing`、可彻底终止。
8. 重启恢复与对账：`waiting_resume`（含人工暂停）重启后不自动续跑/终止；已暂停的 `dispatched` 任务由调度器 `reconcileUnreported` 在 `cancel_requested_at` 超 `cancelSettleMs` 后自行结算 `done(cancelled)` 并保留暂停标记；`queued` 待续跑提示词已持久化。彻底终止以任务结算/自身收敛为准：run 先标 `cancelled`，client 随后回报 `cancelled`，对应 `run_node` 记 `failed(cancelled)`；迟到的结果按 `S-08` 首份为准，不再改变 run 状态。

失败路径：

- 未知 run → `404`；决策值非 `pass`/`reject` → `400`。
- 非 `waiting_confirm` 状态下提交决策 → `409 invalid_state`，不改变节点状态。
- `reject` 但节点没有回退边 → `run_node(failed, missing_rollback_edge)`，`run.failed`（保存校验应已拦截，运行期兜底）。
- 取消/暂停时调度器不可用 → 返回 `503`，run 保持原状态，允许重试（不写入半取消/半暂停状态）。
- `cancel {mode:"pause"}` 的 `mode` 非 `pause`/`terminate` 或未知字段 → `400 validation_error`；`queued` 无任务/会话暂停 → `409 invalid_state`（`pause_not_supported`）不改写为终态；暂停在途任务尚未结算时续跑 → `409 task_not_resumable`；暂停无会话续跑 → `409 session_missing`。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.3 推进规则、§4.5 判定与回退（`confirm` 语义与 `autoConfirm`）、§4.6 失败与取消、§4.16 外部可续跑中断/续跑提示词/人工暂停与彻底终止（状态矩阵、竞态、幂等、重启恢复）。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约（`decide` / `cancel(runId, actor?, mode?)` / `resumeNode({prompt?})`）与 [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1（`API-45` 可选 `RunCancelRequest`、`API-54` 可选 `RunResumeRequest`）。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.6 失败与取消：彻底终止经 `cancelTasks` 任务级取消并清暂停标记，`cancelInstances` 电平持续到结算；人工暂停经 `pauseTasks` 在暂停事务内打取消+暂停标记。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §4 状态机与不变量、§4.10：`pauseTasks`/`cancelTasks` 清暂停标记/`reconcileUnreported` 暂停结算/`cancelInstances` 幂等、取消以结算为准。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-009` | 推进到 `confirm`：不产生任务、`run=waiting_confirm`、`run_node=waiting_confirm`；提交 `pass` 后 `approved` 并推进 seq |
| R2 | `TC-RUN-010` | `autoConfirm=true`：confirm 不等待，直接 `approved` 并推进；`review` 驳回重跑经过 confirm 时同样自动通过（`message=auto`） |
| R3 | `TC-RUN-011` | 提交 `reject`：节点 `rejected`，回退边目标以 `visit+1` 重新执行，并续跑该目标上一轮 session；prompt 只带人工驳回文案与意见，不含专家块；重跑完成后再进入 confirm 为 `waiting_confirm`（`visit=2`、无 `taskId`、保留 `enter_reason`），`pass` 后走到 `end` |
| N1 | `TC-RUN-012` | 取消：节点 `dispatched` 时经 `cancelTasks` 下发取消、`cancelInstances` 电平持续到结算、run `cancelled`、不再入队；重复取消幂等；非 `waiting_confirm` 提交决策返回 `409` |

补充用例：`TC-RUN-049` 取消运行中的 run 只影响目标，同工作区排队 run 继续被选中（`REQ-0011`）；`TC-RUN-055` confirm 驳回回退路径目标开启 `resetContextOnReentry` 时以新 session 派发（任务无 `resumeSessionId`）、prompt 含人工驳回文案与 `[专家]` 块；`confirm` 节点仍不派发且其 `resetContextOnReentry: true` 被定义校验拒绝；组件级 `tests/components/run/service.test.ts` 亦覆盖 confirm 驳回重置路径。`REQ-0115` 扩展补充（2027-01-01，普通描述标题）：`tests/components/run/service.test.ts` 新增人工暂停运行中/迟到结果实际结果优先/暂停 no-op 状态矩阵/暂停 queued（无任务 409、续跑窗口撤回、确认答复退回）/暂停无会话 `session_missing`/彻底终止覆盖暂停意图与重启恢复/`resumePrompt` 校验与下发等 8 用例；`tests/components/http-gateway/run-interrupt.test.ts` 覆盖 HTTP `API-45` 可选 `mode`、400/409/503、暂停矩阵/幂等/释放执行位与同工作区其他 run 不受影响、彻底终止清标记与重启恢复；`tests/components/scheduler/service.test.ts` 覆盖 `pauseTasks`/`cancelTasks` 清暂停标记/对账。测试落盘：`tests/components/http-gateway/run-confirm.test.ts`、`tests/components/http-gateway/run-queue.test.ts`、`tests/components/http-gateway/run-interrupt.test.ts`、`tests/components/run/service.test.ts`、`tests/components/scheduler/service.test.ts`。frontmatter `tests` 已补齐并转 `verified`。

## 6 覆盖边界

- 不覆盖审核 verdict 解析（`SCN-0302`）。
- 不覆盖 `waiting_confirm` 超时自动决策：本期没有该策略（转 `OQ-28` 一并评估）；人工暂停/续跑（`cancel {mode:"pause"}`、`resumeNode` 提示词）已由 `REQ-0115` 纳入本场景与 `SCN-0306`。
- 不覆盖跨工作区 run 迁移或跨实例取消；同工作区多 run 的取消/暂停隔离由 `SCN-0312` 与 `TC-RUN-049` 补充。
- 不覆盖客户端进程优雅停机：仍由信号处理，`OQ-25` 已关闭该部分。
- 不覆盖暂停后无会话新建会话续跑（`REQ-0115-OQ2` 保持拒绝 `pause_not_supported`/`session_missing`）与列表/队列批量暂停（仍仅彻底终止）。
