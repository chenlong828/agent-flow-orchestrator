---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-21
flow: FLOW-RUN-008
scenario: SCN-0312
domain: 工作流编排
valueStream: 工作流运行
title: 同工作区多运行的排队与人工等待调度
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
    heading: 4.3 推进规则
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.8 并发与恢复
  - path: docs/design/components/scheduler/spec.md
    heading: 4.9 排队优先级与按实例门禁
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
tests:
  - role: R1
    id: TC-RUN-041
  - role: R2
    id: TC-RUN-042
  - role: R3
    id: TC-RUN-043
  - role: N1
    id: TC-RUN-044
externalRefs: []
---

# 同工作区多运行的排队与人工等待调度

## 1 场景与价值

同一工作区已经有一个运行在执行时，研发人员仍可提交新的运行：新运行进入就绪队列，不立即抢占当前节点；当前运行进入人工判断（`waiting_confirm` / `waiting_resume`）时释放执行位，调度器从其他就绪运行中选择下一条。人工答复到达后，运行按答复时间优先恢复；多个答复按先后排序；没有任何答复时当前运行继续执行到需要人工判断或结束，再选择下一条就绪运行。没有就绪运行时保持等待。

结果：同一工作区的多个运行不会互相拒绝，人工等待不空占工作区执行位，人工答复能够按明确顺序恢复，运行进入 `queued` 时在列表/详情可见、可取消。

## 2 入口

- HTTP：`POST /api/v1/workflows/{id}/runs`、`GET /api/v1/runs`、`GET /api/v1/runs/{id}`、`POST /api/v1/runs/{id}/cancel`、`POST /api/v1/runs/{id}/nodes/{nodeId}/decision`、`POST /api/v1/runs/{id}/nodes/{nodeId}/resume`。
- 领域：`CMP-run-orchestrator` 的 `start` / `decide` / `resumeNode` / `cancel` / `handleTaskResult` / `advance`，以及工作区选择与 `resumePending`。
- 执行面：`CMP-scheduler.enqueue` / `resumeTask` / `cancelTasks` / `poll` / `acceptResult` / `inspect`。

## 3 运行序

流程定义：`FLOW-RUN-008`。

1. 启动第一个 run：进入 `queued`；工作区无 `running` run 时被选中，run 转 `running`，首节点任务入队。
2. 同一工作区启动第二个 run：不返回 `run_conflict`，第二个 run 保持 `queued`；第一个 run 节点结算后仍可继续（`continuation_at`），当前 run 优先继续，第二个 run 等待。
3. 第一个 run 进入 `waiting_confirm` 或 `waiting_resume`：释放执行位；工作区选择选中第二个 run，第二个 run 转 `running`。
4. 第一个 run 得到人工答复（`decide` / `resumeNode`）：保留 `answered_at` 并进入 `queued`；若第二个 run 正在执行，等待其当前节点结算，节点一旦选中不中途被打断。
5. 第二个 run 节点结算后重新选择：已答复 run 按 `answered_at` 升序优先；多个已答复按先后；没有已答复时当前 run 按 `continuation_at` 继续；再没有则按 `queued_at` FIFO。
6. 已答复 run 再次进入节点结算：若期间没有其他答复，它按 `continuation_at` 继续；若又有更早的答复，按第 5 步重新排序。
7. 没有 `queued` run 时等待；新 run、人工答复、节点结算或取消都会触发所属工作区的选择。
8. 取消 `queued` / 等待人工的 run：直接终态，无任务取消；取消 `running` run：只对目标 task 调 `cancelTasks`，随后释放执行位给下一条；同工作区其他 run 不受影响。
9. 服务重启：`queued` / `running` / `waiting_confirm` 按持久化的队列字段恢复选择顺序；已接受但未推进的结果补结算；`waiting_resume` 保持人工等待。

失败路径：

- 同工作区第二个 run 不再返回 `409 run_conflict`；图非法/专家缺失等启动校验失败仍按 `400`，不建 run。
- 取消时调度器不可用/任务不存在：按 run 取消错误返回；不产生新的 run 任务。
- 选中 run 的派发因领域错误失败：该 run 收敛为 `failed(advance_failed)`，工作区继续选择下一条；基础设施错误不归责到其他 run。
- 同一个节点被 API 重复决策/续跑：按各自状态的幂等/`409 invalid_state` 语义处理，不重复创建任务。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §2 不变量、§3 公共契约、§4.1 run 状态机、§4.3 推进规则、§4.8 并发与恢复。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §4.4 技能集、§4.9 排队优先级与按实例门禁、§4.6 取消。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点与 §5.9 DTO。
- [`executor-http-v3`](../../../../contracts/executor-http-v3.md) §9 容量与并发（同一工作区同时只推进一个运行的节点任务的产品约束不变）。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-041` | 同工作区第二个 run 启动后 `queued`；第一个 run 进入 `waiting_confirm` 后第二个 run 被选中；第一个 run 答复后等第二个当前节点结束，再按 `answered_at` 优先恢复；没有更高优先级时当前 run 继续 |
| R2 | `TC-RUN-042` | 两个等待确认的 run 先后得到答复时，先答复的 run 先恢复；当前线性 run 的节点结束后按答复优先切换；所有答复 run 结束后当前 run 继续 |
| R3 | `TC-RUN-043` | `waiting_resume` 的 run 释放执行位，另一个 run 先运行；在前一个 run 节点结束前不重开超时 task，节点结束后按答复优先恢复并调用 `resumeTask` |
| N1 | `TC-RUN-044` | 取消排队 run 不影响运行中的 run；取消运行中的 run 只取消目标任务并触发下一条；`queued` 状态可在列表过滤 |

补充用例：`TC-RUN-046` HTTP 端口返回 `queued`、`state=queued` 过滤与取消排队 run；`TC-RUN-047` 重启扫描补结算已接受任务、当前 run 继续且排队顺序保持；同工作区时间重叠 run 的提示词隔离见 `SCN-0309` 的 `TC-RUN-045`。

`REQ-0115` 补充（2027-01-01，普通描述标题）：人工暂停（`cancel {mode:"pause"}`）运行中 run 同样释放执行位并触发 `scheduleInstance` 让同工作区其他 queued run 可运行；暂停/彻底终止仅作用于目标 run，不取消或修改同工作区其他 run 的 task；暂停后的迟到结果不误结算为终态（保持 `waiting_resume(manual_pause)`）、彻底终止覆盖暂停意图并清暂停标记。断言见 `tests/components/run/service.test.ts` 新增「人工暂停运行中：waiting_resume(manual_pause)、释放执行位、幂等、迟到 cancelled 与续跑」等用例、`tests/components/http-gateway/run-interrupt.test.ts` 暂停矩阵/同工作区隔离断言及 `tests/components/http-gateway/run-queue.test.ts` 既有取消回归。

测试落点：`tests/components/run/service.test.ts`、`tests/components/http-gateway/run-queue.test.ts`。

## 6 覆盖边界

- 不覆盖同一工作区同时执行多个节点任务；一个工作区仍只有一个执行位，fan-out 为第二期。
- 不覆盖跨工作区迁移 run；run 仍绑定自己的 workspace/instance。
- 不覆盖 UI 的排队展示/排序交互；UI 按 `RunState.queued` 与 REST 契约接入。
- 不覆盖手动调序、队列长度上限与队列优先级字段。
- 不覆盖不同 client 之间的调度；同一 client 下的多个工作区按容量并行，跨 client 仍独立。
- 不覆盖 UI 的暂停/终止两选项交互与按 `interruptKind` 文案展示（由 `af-ui` `SCN-0044`/`SCN-0004` 覆盖）；`REQ-0115` 不新增 run 状态或队列优先级。
