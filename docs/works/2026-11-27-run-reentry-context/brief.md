---
layer: works
module: run
status: active
updated: 2026-11-27
procedure: 2026-11-27-run-reentry-context
level: P2
---

# 工序：回退重跑的进入上下文收敛

## 1 背景

用户 2026-11-27 提出：节点被人工（`confirm` 驳回）或智能体节点（`review` 判定 fail）驳回后重新进入时，不应重新带入全部专家上下文，只注入 Skill 与驳回原因；并明确要求与「人工选择决策后重新进入」的行为一致。

现状（[`CMP-run`](../../design/components/run/spec.md) §4.4/§4.5）：

- 回退由 [`advance.ts#stepRejected`](../../../src/components/run/advance.ts) 给回退路径每个节点建 `visit+1` 新行，`enter_reason` 只存指针；
- 派发由 [`dispatch-ops.ts#dispatchNode`](../../../src/components/run/dispatch-ops.ts) 组装完整 prompt（含 `[专家]` 块），入队时带专家的 `skillIds`，**不带** `resumeSessionId`；
- 因此回退重跑会新建 session，模型重新收到专家身份/职责与技能集；
- 人工确认点决策走 [`commands.ts#decide`](../../../src/components/run/commands.ts)：用 `run_node.session_id` 作为 `resumeSessionId` 续跑同一 session，prompt 追加 `[人工确认]` 块。

用户所指的「人工选择决策后重新进入」即确认点续跑：模型在同一 session 内继续，不重建上下文。本次要把驳回后的回退重跑对齐到这一行为。

## 2 范围

| 做 | 不做 |
|---|---|
| 回退重跑复用该节点上一轮 `session_id`（`resumeSessionId`） | 不改 `review`/`confirm` 的判定与回退边语义 |
| 回退重跑 prompt 不再拼 `[专家]` 块，只保留任务头 + `[本次进入]` | 不改首次进入的 prompt（仍带 `[专家]`） |
| Skill 集按节点专家照常随任务下发（`skillIds`） | 不改 `TaskRequest` / `skillSet` / 调度器 schema |
| 上一轮无 session 视为不变量破坏，run 失败 | 不改数据库 schema、HTTP 产品契约、UI |
| 人工确认续跑同样去专家块 | 不改超时续跑（`resumeTask`）本身 |

## 3 关键决策（已确认）

| 问题 | 结论 |
|---|---|
| 是否复用上一轮 session | 是，`resumeSessionId` 续跑（方案 A） |
| 回退重跑是否保留 `[专家]` 块 | 否，只留任务头 + `[本次进入]`，进入块写「第 N 次进入」 |
| 人工确认点续跑的 prompt 是否也去掉 `[专家]` 块 | 是，保持两条续跑路径一致 |
| 上一轮 `session_id` 为空时 | 视为不变量破坏，run 以 `session_missing` 失败，不新建 session |
| 回退路径上的 `review` 节点自身是否也续跑 | 是，所有实际派发的重入节点按同一续跑模式处理 |

## 4 验收标准

1. `review` fail 回退：目标节点与回退路径上的普通节点以 `visit+1` 重跑，`TaskRequest.resumeSessionId` 等于各自上一轮 `run_node.session_id`；prompt 含 `[本次进入]` 与驳回理由，不含 `[专家]`；`skillIds` 与首次进入相同。
2. `confirm` 驳回回退：行为同上，`[本次进入]` 文案为「人工在「<节点>」节点驳回」+ 驳回意见。
3. 上一轮无 `session_id`：当前节点与 run 以 `session_missing` 失败，不新建 session、不再派发。
4. 首次进入：prompt 仍含 `[专家]`，行为不变。
5. 人工确认点续跑：prompt 含 `[人工确认]`，不含 `[专家]`；仍续跑同一 session。
6. `bun run check`、`bun run quality:report`、`bun run docs:check` 通过；相关场景卡断言同步。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-REN-01` | change | run | 回退重跑解析上一轮 session，派发时传 `resumeSessionId`；缺失按 `session_missing` 失败 | 完成 |
| `T-REN-02` | change | run | 重新进入的 prompt 跳过 `[专家]` 块，进入块写第 N 次进入 | 完成 |
| `T-REN-03` | change | run | 确认点续跑 prompt 同样去专家块 | 完成 |
| `T-REN-04` | test | run | prompt、回退续跑、review 重入、确认续跑与缺失 session 失败测试 | 完成 |
| `T-REN-05` | docs | design | `run/spec.md`、`executor-http-v3.md`、`SCN-0302`/`SCN-0303` | 完成 |
| `T-REN-06` | docs | requirements | 建 `REQ-0005`（回退重跑的进入上下文）并登记场景 | 完成 |

## 6 装载清单

`src/components/run/prompt.ts`、`src/components/run/dispatch-ops.ts`、`src/components/run/entry.ts`、`src/components/run/advance.ts`、`src/components/run/commands.ts`、`src/components/run/store-node-read.ts`、`tests/components/run/prompt.test.ts`、`tests/components/run/service.test.ts`、`tests/components/http-gateway/run-signals.test.ts`、`docs/design/components/run/spec.md`、`docs/design/contracts/executor-http-v3.md`、`docs/design/scenarios/workflow-orchestration/workflow-execution/review-verdict-and-rollback/scenario.md`、`docs/design/scenarios/workflow-orchestration/workflow-execution/confirm-and-run-control/scenario.md`。

## 7 关联

- 需求：[`REQ-0005`](../../requirements/REQ-0005-run-reentry-context.md)。
- 场景：`SCN-0302` 节点判定、回退与会话日志回传；`SCN-0303` 人工确认与运行控制。
- 设计依据：`CMP-run` §4.4/§4.5/§4.9；`executor-http-v3` §5 `TaskRequest.resumeSessionId`、`C-15`。
- 先例：[`2026-11-18-review-verdict-mcp/human-interaction.md`](../2026-11-18-review-verdict-mcp/human-interaction.md) 已确立「确认后用同一 session 继续，避免重做与丢上下文」。
