---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-29
flow: FLOW-EXE-SETTLE-001
scenario: SCN-0202
domain: 工作流编排
valueStream: 执行面调度
title: 执行面结果回收与未回报重派
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-scheduler
    path: src/components/scheduler/service.ts
    symbol: createScheduler
  - component: CMP-scheduler
    path: src/components/scheduler/result.ts
    symbol: createResultHandler
  - component: CMP-scheduler
    path: src/components/scheduler/usage.ts
    symbol: normalizeTaskUsage
  - component: CMP-instance
    path: src/components/instance/service.ts
    symbol: createInstanceService
docs:
  - path: docs/design/components/scheduler/spec.md
    heading: 4 状态机与不变量
  - path: docs/design/components/scheduler/spec.md
    heading: 4.5 结果结算
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.3 执行面端点
  - path: docs/design/components/scheduler/spec.md
    heading: 6 验证计划
tests:
  - role: R1
    id: TC-EXR-001
  - role: R2
    id: TC-EXR-002
  - role: R3
    id: TC-EXR-003
  - role: N1
    id: TC-EXR-004
externalRefs: []
---

# 执行面结果回收与重派收敛

## 1 场景与价值

client 执行完任务后回报结果；调度器以第一份被接受的结果结算，并按错误类别决定「重派」还是「终止」。

结果：每个任务最终收敛到一个结局——成功、失败、取消或超时；失败与超时直接结算、不自动重跑；只有「没交结果」的任务（client 崩溃、响应丢失）回到队列重派，且不因为重复上报覆盖已有结论。

## 2 入口

实现后入口（当前 `planned`，frontmatter `entries` 待补齐）：

- HTTP：`CMP-http-gateway` 的执行面路由（`P-02` → `POST /api/v1/executor/tasks/{taskId}/result`）。
- 领域：`CMP-scheduler` 的 `acceptResult`；重派判定在 `poll` 内执行。

## 3 运行序

流程定义：`FLOW-EXE-SETTLE-001`。

1. client 上报结果：`status`、`attempt`、`message`、`error`、`usage`、`sessionId`、时间。
2. 调度器判定接受：`taskId` 未知或不属于该 client 的实例 → `404 task_not_found`；任务已 `done` → `accepted=false`；否则接受并写入结局（`S-08`）。
3. `attempt` 不参与接受判定：重派后旧副本先交结果仍然算数（契约 §8 的既定代价）。
4. 结算：按 [`CMP-scheduler` §4.5](../../../../components/scheduler/spec.md) 直接写入结局——失败/超时（含 `idle_timeout`）一律 `done(failed)`，**不自动回队**（用户 2026-11-11 裁决）；需要重跑由上游新建任务。结果被接受后（`accepted=true`，含成功/失败/取消/超时），调度器在独立事务按 `(task_id, attempt)` 幂等写入 `result.usage` 到 `task_usage`（`usage=null`/无有效 token 不写行；写入失败被吞掉、不改变 `accepted`/结算/推进；同一 task 多 attempt 各自成行、重复/迟到结果不改写）。
5. 未回报重派：`now > dispatchedAt + timeoutMs + resultGraceMs`（60s）或 `now - client.lastPollAt > clientSilentMs`（120s）且**没有收到结果** → 回到 `queued`，`attempt + 1`，`notBefore = now + taskRetryDelayMs`（默认 5000ms）；超过 `taskMaxAttempts`（默认 3）后 `done(failed)`。
7. 工作区失败收敛：`failed(workspace)` → 只结算同一 run 的其余 `queued`/`dispatched` 任务；其他 run 的任务保留，等自己被选中后执行；实例保持 `active`（无 `blocked`）。

失败路径：

- 未知 `taskId`：`404 task_not_found`，不创建任务、不写结果。
- 重复上报：`200 accepted=false`，不覆盖首份结果。
- 结果体超过 `maxResultBytes`：`413`，任务不结算（`SCN-0205`）。
- 结果形状非法（`status` 不在闭集、`succeeded` 带 `error`）：`400 validation_error`，任务不结算。

## 4 不可变引用

- 契约：§4.2 `P-02` 语义与错误、§6 `S-02`/`S-08`、§8 失败与恢复矩阵、§4.2 #4 的错误码约定（`timeout` / `prompt_timeout` / `idle_timeout`）。
- 重试策略表与阈值：`CMP-scheduler` 规格 §4.5；退避与次数来自 `CMP-config`。
- 结果 token 用量持久化：`CMP-scheduler` 规格 §2/§4.5/§6、迁移 `0007_task_usage.sql`（`task_usage` 归 `CMP-scheduler` 唯一写入）；根契约 `dashboard-stats-v1` §5/§8 与根需求 `REQ-0104`；`TaskResult.usage` 加法可选字段见 `executor-http-v3` §11.12（两份副本最小同步，D5 全量对账保留 `REQ-0104-OQ3`）。
- `failed(workspace)` 的实例级语义：`CMP-instance` 规格 §4.1（不再摘除实例）；多 run 场景见 `SCN-0312`。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-EXR-001` | 首份 `succeeded` 结果 `accepted=true`，任务 `done(succeeded)`；重复上报 `accepted=false` 且结果不被覆盖；未知 `taskId` 返回 404 `task_not_found` |
| R2 | `TC-EXR-002` | 失败/超时结果一律直接 `done(failed)`、不再派发：`timeout` + `idle_timeout`、`timeout` + `prompt_timeout`、`failed(runtime)`、`failed(asset)`、`failed(scheduler)` 各一例；重复上报只回 `accepted=false` |
| R3 | `TC-EXR-003` | 未回报才回队：任务超过 `timeoutMs + resultGraceMs` 回队、`attempt+1`、快照字段不变；`attempt` 用尽后 `done(failed)`；退避期内不派发；静默回队与旧副本结果由补充用例 `TC-EXR-005` 覆盖 |
| N1 | `TC-EXR-004` | `failed(workspace)` 只结算同一 run（本用例为手工任务）的其余 `queued` 任务，实例保持 `active`；同工作区再次入队可照常派发（不再有 `blocked`）；重派后旧副本先交结果仍被接受（首份为准） |

补充用例：`TC-EXR-008` 同实例其他 run 的排队任务不被 workspace 失败结算（`REQ-0011`）；结果 token 用量持久化由 `TC-EXU-001`–`TC-EXU-004`（`tests/components/scheduler/service.test.ts`：完整/旧格式/仅 total、缺 total 由分量求和、空值/缺失/非法/未知/部分合法、同 task 多 attempt、失败/取消/超时带 usage、重复上报、写入失败隔离）与 `TC-RUN-USAGE-001`–`TC-RUN-USAGE-005`（`tests/components/run/task-usage.test.ts`：经 HTTP 结果面 `handleTaskResult` 的成功推进、失败/取消/超时、缺失/部分/非法、多 attempt 超时续跑、写入失败隔离）覆盖，均通过（2026-12-29 T3/T4 实跑，纳入全量 663 pass / 1 skip / 0 fail）。

## 6 覆盖边界

- 不覆盖派发与容量（`SCN-0201`）、停止与取消（`SCN-0204`）、制品下载（`SCN-0203`）、协议与凭据（`SCN-0205`）。
- 不覆盖 prompt 内的重试提示、任务拆分与上游重跑决策。
- 不覆盖失败后的自动重试——当前不重试；重跑由上游新建任务。
- 不覆盖 Dashboard 统计聚合本身的窗口/分桶/排名/资产快照口径（由 `SCN-0320` 覆盖）；本场景只覆盖结果被接受时的 `task_usage` 幂等持久化与 `usage` 兼容/失败隔离。
