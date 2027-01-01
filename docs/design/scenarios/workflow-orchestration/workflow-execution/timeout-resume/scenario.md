---
layer: design
module: workflow-orchestration
status: verified
updated: 2027-01-01
flow: FLOW-RUN-003
scenario: SCN-0306
domain: 工作流编排
valueStream: 工作流运行
title: 超时节点继续跑
entries:
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-scheduler
    path: src/components/scheduler/service.ts
    symbol: createScheduler
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4 状态机与不变量
  - path: docs/design/components/scheduler/spec.md
    heading: 3 公共契约
  - path: docs/design/components/scheduler/spec.md
    heading: 4 状态机与不变量
tests:
  - role: R1
    id: TC-RUN-017
  - role: R2
    id: TC-RUN-018
  - role: R3
    id: TC-RUN-019
  - role: N1
    id: TC-RUN-020
externalRefs: []
---

# 超时节点继续跑

## 1 场景与价值

执行节点被 client 以超时或**明确外部原因可续跑中断**（`REQ-0115`：外部模型网关认证失败/上游不可用/网络异常三个外部码，见 `CMP-scheduler`/`CMP-run-orchestrator` 规格 §4.16）结束且结果带 `sessionId` 时，编排侧不把 run 直接判死，而是把节点与 run 置 `waiting_resume` 并记录 `interruptKind`（`timeout`/`external`）；运维/UI 调用续跑端点后，**同一个 task** 从 `done` 重开为下一 attempt，`attempt+1` 并写入 `resume_session_id`（可选同时写入 `resume_prompt` 并随 `TaskEnvelope.resumePrompt` 下发），client 用 `session/resume` 继续同一 session。节点 visit 不变、taskId 不变、原 `task.prompt` 不变，`resumeCount` 在该 visit 成功派发续跑时 +1，基础推进与结算代码继续生效。

结果：超时与明确外部中断不再必然导致整条流程重跑；一次人工动作即可把原任务接上（可附可选提示词），旧 attempt 的日志与 `task_attempt.resume_prompt` 快照保留；未命中外部清单/内部确定性失败/无 `sessionId` 仍按既有 `failed` 终态终止（默认终止，分类清单可扩展）。

前置：当前节点因超时或清单内外部可续跑失败进入 `waiting_resume`；`run_node.task_id` 与 `run_node.session_id` 非空；实例 `active` 且节点 `enabled`。

## 2 入口

- HTTP：`POST /api/v1/runs/{id}/nodes/{nodeId}/resume`。
- 领域：`CMP-run-orchestrator.resumeNode` → `CMP-scheduler.resumeTask`；HTTP 请求体可选 `{prompt?: string}`（见 `CMP-http-gateway` `API-54`）。
- 读：`GET /api/v1/runs/{id}` 返回 `waiting_resume`、`interruptKind`、节点 `interruptKind`/`resumeCount` 与对应错误；`API-62` 返回 `resumePrompt`。

## 3 运行序

1. client 上报 `timeout`（带 `sessionId`）或清单内外部可续跑失败（`status=failed`、`class=runtime`、`error.code ∈ {external_gateway_auth_failed,external_upstream_unavailable,external_network_failed}` 且带 `sessionId`）：scheduler 按既有规则结算 task（超时记 `done(failed)`/`error.class=timeout`，外部码记 `done(failed)`/`class=runtime`）；`CMP-run-orchestrator` 按 `resume-policy` 共享清单把 `run_node` 与 `run` 置 `waiting_resume` 并写 `interrupt_kind=timeout|external`，保留结果 `error`/`message`/`session_id`，不写 `finished_at`、不归档、不推进；`run.error=null`、`outcome=null`。
2. 等待期没有在跑任务，且不占工作区执行位；同工作区可启动其他 run（不返回 `run_conflict`）；可 `cancel {mode:"pause"}`（保持 `waiting_resume` 原原因，no-op）或彻底终止（节点 `failed(cancelled)`、run `cancelled`，清暂停意图）。
3. 调用续跑端点（可选 `{prompt}`）：`CMP-run-orchestrator` 校验并归一化提示词（trim 后空=缺省；非字符串/超 16384 UTF-8 字节 400 `validation_error`，校验先于幂等/状态检查），校验节点 `waiting_resume`、task/session 非空、实例与节点可派发、task 满足重开资格（超时类/三外部码/人工暂停 `cancelled`+`pause_requested_at`）；写入 `run_node.resume_prompt` 后节点/run 进入 `queued`（`answered_at=now`）。已排队/已派发重复调用幂等返回当前详情、不覆盖已排队提示词。
4. 取得执行位后由 `resumeTask` 把同一个 task 改为 `queued`、`attempt+1`、写入 `resume_session_id` 与 `resume_prompt`（无提示词显式写 NULL 覆盖旧值）、`answered_at` 并清空 `continuation_at`/`pause_requested_at`；唤醒该 client 的 poll。工作区忙或已有更早答复时节点先保持 `queued`（`run_node.resume_prompt` 已持久化，重启恢复后仍携带）。
5. `CMP-run-orchestrator` 在 task 重开后把同一 `run_node` 行改回 `dispatched`（visit 不变）、`resume_count+1`、清 `interrupt_kind`/`resume_prompt`、run 改回 `running`。
6. client 下一次 poll 拿到同一 `taskId` 的新 attempt、`resumeSessionId`，有提示词时另带 `resumePrompt`；client `session/resume` 后按契约选择发送原 `task.prompt`（默认）或固定续跑提示模板（人工提示词，不含专家块、不重复原任务提示词），继续同一 session；结果按新 attempt 上传日志并结算，`task_attempt.resume_prompt` 保留该 attempt 快照、`task.prompt` 不变。
7. 再次命中超时/清单外部原因可再次进入 `waiting_resume`，人工可反复续跑并每次携带/不携带提示词；`resumeCount` 累计、`RunNodePrompt.resumePrompt` 反映当前值；无 TTL、无次数上限。未命中清单/内部确定性失败/普通 `cancelled` 仍按既有终态，不因先前续跑放宽（`REQ-0115` 默认终止）。

失败路径：

- timeout/外部可续跑结果没有 `session_id` → 保持现状 `failed`，run 失败（不新建会话）。
- 未命中外部清单的失败（`prompt_failed`、workspace/asset/protocol/internal、`verdict_invalid`、`dispatch_attempts_exhausted` 等）→ 既有 `failed` 终态，不进入 `waiting_resume`。
- 非 `waiting_resume` 调用续跑（含已进入 `queued` 的重复续跑之外的非法状态）→ `409 invalid_state`（reason 见 `CMP-run-orchestrator` §4.16）；已排队续跑幂等返回当前详情、不覆盖已排队提示词。
- task 不是可重开 `done`（timeout 类/三外部码/人工暂停 `cancelled`+`pause_requested_at`）或不属于该 client → scheduler 拒绝（`task_not_resumable`），节点保持等待；缺 `task_id`/`session_id`、实例或节点不可派发 → `409 invalid_state`，不偷偷排队；无 session（含人工暂停无会话）`session_missing`。
- `prompt` 非字符串/超 16384 UTF-8 字节/未知字段 → `400 validation_error`，不写状态。
- 重开后旧 attempt 的迟到结果 → `acceptResult` 按 attempt 已结算返回 `accepted=false`，不会再次结算。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约、§4 状态机与 §4.16 外部可续跑/续跑提示词/人工暂停：`waiting_resume`、`resumeNode`、`RunSummary/RunNodeView/RunNodePrompt` 字段。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §3 公共契约、§4 状态机与 §4.10：`resumeTask`、`resume-policy` 共享清单、重开资格、提示词与 attempt 快照、`pauseTasks`/对账。
- [`executor-http-v3`](../../../../contracts/executor-http-v3.md) §5 与 §11.14：`TaskRequest.resumeSessionId` 驱动 `session/resume`，加法可选 `resumePrompt` 驱动 client 最终 prompt 选择；外部结果码为 `status=failed`+`class=runtime`。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1/§5.9：`API-54` 可选 `{prompt}`、`400/409` 语义与 DTO 字段。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-017` | timeout + `sessionId` → node/run `waiting_resume`，`finishedAt=null`、`outcome=null`；`resumeNode` 后进入 `queued`，空闲工作区选中后 node `dispatched`、run `running`，scheduler 收到同一 taskId 与 sessionId |
| R2 | `TC-RUN-018` | HTTP 续跑后 client 拿到同一 `taskId`、`attempt=2`、`resumeSessionId`；上传 attempt 2 日志并回报成功后节点 `succeeded`、后继 `dispatched` |
| R3 | `TC-RUN-019` | `waiting_resume` 下取消：run `cancelled`、节点 `failed`，不再推进 |
| N1 | `TC-RUN-020` | timeout 无 `sessionId` 仍按现状 `failed`，不进入 `waiting_resume` |

补充用例：`TC-RUN-043` 覆盖 `waiting_resume` 释放执行位、其他 run 先运行、节点结束后按答复优先恢复。回归约束：节点 `resetContextOnReentry` 仅作用于回退重入，不改变超时续跑——即使节点字段为 `true`，续跑仍是同一 task 与同一 `resumeSessionId`、原 prompt 不变（回归对照 `TC-RUN-058`，不新增验收断言口径）。`REQ-0115` 扩展补充（2027-01-01，普通描述标题）：`tests/components/run/service.test.ts` 新增「外部可续跑结果进入 waiting_resume(external)；无 session/未命中清单保持既有终态」「续跑提示词校验/归一/下发/幂等/多次续跑与 resumeCount」「暂停后迟到结果实际结果优先…」等用例；`tests/components/http-gateway/run-interrupt.test.ts` 覆盖外部结果路由、提示词 400/幂等/持久化/多次续跑/`RunNodePrompt.resumePrompt`、重启恢复与归档/计时回归；`tests/components/scheduler/service.test.ts` 覆盖重开资格、提示词校验/attempt 快照、`pauseTasks`/`cancelTasks`/对账。测试落盘：`tests/components/run/service.test.ts`、`tests/components/http-gateway/run-signals.test.ts`、`tests/components/http-gateway/run-interrupt.test.ts`、`tests/components/scheduler/service.test.ts`。

## 6 覆盖边界

- 不覆盖无结果超时（`S-02`，没有 `sessionId`）；无 session 的失败结果按既有终态终止（`REQ-0115` D6①）。
- 不覆盖 TTL / 次数上限（当前不做）。
- 不覆盖 confirm 同 visit 的日志键覆盖（另立工序）。
- 不覆盖人工暂停状态矩阵/彻底终止/迟到结果竞态（由 `SCN-0303` 覆盖）与 client 最终 prompt 组装（由 `af-client` `SCN-0001` 与跨项目 `WS-TC-0129` 覆盖）；本场景验证编排侧双向可续跑中断、同一 task 重开、提示词持久化/下发与 attempt 防重。
