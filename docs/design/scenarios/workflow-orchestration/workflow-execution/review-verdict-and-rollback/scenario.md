---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-27
flow: FLOW-RUN-002
scenario: SCN-0302
domain: 工作流编排
valueStream: 工作流运行
title: 节点判定、回退与会话日志回传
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
  - path: docs/design/contracts/executor-http-v3.md
    heading: 4.4 `P-04` 上传会话日志
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.5 判定与回退
  - path: docs/design/components/scheduler/spec.md
    heading: 4 状态机与不变量
tests:
  - role: R1
    id: TC-RUN-005
  - role: R2
    id: TC-RUN-006
  - role: R3
    id: TC-RUN-007
  - role: N1
    id: TC-RUN-008
externalRefs: []
---

# 节点判定、回退与会话日志回传

## 1 场景与价值

每个执行节点结束后，client 先把本节点的 ACP 事件日志（JSONL + gzip）上传给调度器，再上报结果。`review` 节点通过 MCP 信号提交结构化 verdict：`pass` 继续走 seq 出边，`fail` 沿该节点预设的回退边退回指定祖先节点重新执行。调度器负责校验 verdict、执行回退与轮次控制，client 不参与判定，最终消息正文不参与判定。

结果：节点日志可按 run/节点回读；判定失败时执行回到设计期指定的节点而不是模型随机选择；反复失败有轮次上限，不会无限烧 token。

前置：run 已启动（`SCN-0301`）；节点任务已派发；client 已按 v3 契约获得 `taskSpacePath`。

## 2 入口

- HTTP（执行面）：`POST /api/v1/executor/tasks/{taskId}/session-log?attempt=n`（`P-04`）；`POST /api/v1/executor/tasks/{taskId}/result`（`P-02`，经 `CMP-run-orchestrator` 包装）。
- 领域：`CMP-run-orchestrator` 的 `attachSessionLog` / `handleTaskResult`；`CMP-scheduler.acceptResult`（不变）。
- 读：`GET /api/v1/runs/{id}/nodes/{nodeId}/session-log`（产品面）。

## 3 运行序

流程定义：`FLOW-RUN-002`。

1. client 节点执行结束 → 打包 ACP 事件为 `application/x-ndjson` + `Content-Encoding: gzip` → `P-04` 上传（带 `attempt`）。
2. 服务端校验：任务属于该 client、`attempt` 匹配、解压后 ≤ `maxSessionLogBytes`（64 MiB）、sha256 计算；同 `taskId+attempt` 重复上传且内容相同 → `200`（幂等）；内容不同 → `409`。
3. 日志落 `<archive.root>/runs/<runId>/nodes/<nodeId>-<visit>.jsonl.gz`，写 `run_artifact` 元数据。
4. client 上报结果 → `CMP-run-orchestrator.handleTaskResult`：找 `run_node` → **日志不存在 → `409 session_log_missing`，不调 `acceptResult`、不结算**；存在 → `scheduler.acceptResult`。结果被接受后，节点结算的同一事务把结果里的可选 `sessionId` 写入 `run_node.session_id`；未带则保持 `null`，不补写、不推导。
5. 结算 `succeeded`：
   - 普通节点：`run_node(succeeded)`，推进 seq 后继。
   - `review` 的确认优先：`review` 同时挂 `mcp__agentflow__signal` 与 `mcp__agentflow__confirm`；结果含 `confirmation_request`（即使同时带 verdict）→ 节点与 run 置 `waiting_confirm`，不结算 verdict；人 `decide(pass|reject)` 后用同一 `sessionId` 续跑，评审仍须自行提交 `review_verdict`。
   - `review`：只取结果 `signals` 中最后一个合法 `review_verdict`；`pass` → `succeeded` + 推进；`fail` → `run_node(rejected)`，取该节点唯一 `rollback` 边的 `to` 作为回退目标。`message` 不参与判定。
6. 回退：目标节点起重新执行，`run_node` 写 `visit+1` 新行；目标到 review 之间的节点依次重跑；旧行保留为历史。每个重跑节点按启动时冻结快照中自身的 `resetContextOnReentry` 决定：
   - 未开启（缺省/`false`）：取自己上一轮 `run_node.session_id` 作为 `resumeSessionId` 续跑同一 session；review 节点自身重入、`start` 作为回退目标同样续跑。派发 prompt 只渲染 `[本次进入]`（含「第 N 次进入」与驳回理由），不再拼专家块；Skill 集按节点专家照常下发。上一轮 `session_id` 缺失 → 当前节点 `failed(session_missing)`、run 失败，不新建 session。
   - 开启（`true`）：不读取上一轮 `session_id`、不传 `resumeSessionId`，以新 session 派发且不因上一轮缺 session 触发 `session_missing`；prompt 同时含 `[本次进入]` 与 `[专家]` 块（专家块位于进入块之后、前有空行），仍保留任务头、输出要求、确认通道、初始资料与启动诉求原文（`start`）；Skill 集不变。结果回传的新 `sessionId` 写入新 `visit` 行，旧行保持不变。
   - 回退路径上各重入节点按自身配置独立生效、互不传递；`review` 自身重入、`start` 作为回退目标同规则。
7. 轮次上限：任一节点 `visit+1 > run.max_node_visits`（默认 5）→ `run.failed(visit_limit_exceeded)`，不再入队。

失败路径：

- verdict 缺失/非法：没有合法 `review_verdict` 信号 → `run_node(failed, verdict_invalid)`，`run.failed`，**不猜测、不默认 pass、不解析 message JSON**。
- review 确认无答复：run 保持 `waiting_confirm`，不产生 verdict；取消后 run `cancelled`、节点 `failed(cancelled)`，评审不写「已通过」。
- `review` 判定 fail 但没有 `rollback` 出边 → `run_node(failed, missing_rollback_edge)`，`run.failed`（保存校验应已拦截，运行期兜底）。
- 回退重跑缺少上一轮 `session_id`：仅当前节点未开启 `resetContextOnReentry` 时按现状 `failed(session_missing)` 并让 run 失败；开启重置的节点不触发该失败，正常新建 session 派发。
- 日志超限 → `413`，不落存储、不结算；client 需以明确错误上报。
- 结果先到、日志未到 → `409`；client 补传后重试结果成功，任务不重跑（同一 `taskId`）。
- 日志上传失败 → 节点保持 `dispatched`，调度器 `S-02` 到期重派；日志按 `attempt` 区分，不覆盖旧尝试。

## 4 不可变引用

- [`executor-http-v3`](../../../../contracts/executor-http-v3.md) §4.2 `P-02`、§4.4 `P-04`、§3.1 错误码与 §3 常量。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.5 判定与回退、§2 不变量（结果前置日志）。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §4 状态机与不变量：结果首份为准、失败不自动重派（`acceptResult` 语义不改）。
- [`executor-http-v3`](../../../../contracts/executor-http-v3.md) §4.2 `P-02`：结果字段、控制信息边界与「日志先于结果」的前置条件。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-005` | 上传日志 → `200` 且可按 `taskId+attempt` 回读；重复上传按后到覆盖返回 `200` 与 `stored` |
| R2 | `TC-RUN-006` | `review` 返回 `pass` → 节点 `succeeded`、继续 seq；返回 `fail` → 节点 `rejected`、回退边目标以 `visit+1` 重新执行；默认（未开启 `resetContextOnReentry`）回退后各节点以各自上一轮 `session_id` 续跑，prompt 只带 `[本次进入]`、不含 `[专家]`；结果里的 `sessionId` 落对应 `run_node.session_id`，但不出现在产品 API；review 只报 `confirmation_request` 时先进入 `waiting_confirm`，人工答复后续跑同一 session，评审仍须提交 `review_verdict` |
| R3 | `TC-RUN-007` | 回退轮次用尽（`visit > max_node_visits`）→ `run.failed(visit_limit_exceeded)`，不再入队 |
| N1 | `TC-RUN-008` | 未上传日志直接报结果 → `409 session_log_missing`，任务不结算；补传后重试成功；没有 `review_verdict` 信号（即使 message 里有合法 verdict JSON）→ 节点 `failed(verdict_invalid)`，run 失败；结果未带 `sessionId` 时 `run_node.session_id` 保持 `null`；review 确认无答复保持 `waiting_confirm`、不自动 pass，取消后不产生 verdict |

补充用例：`TC-RUN-054` 覆盖回退重入开启 `resetContextOnReentry`：重跑任务不带 `resumeSessionId`、prompt 含 `[本次进入]` 与 `[专家]`（前有空行）且不含 `[人工确认]`、技能集不变；旧 `visit` 行 `session_id` 不变、新 `visit` 行落入新结果 `sessionId`；同一回退路径混合配置下 review 未开启重置仍续跑上一轮 session 且无专家块。组件级 `tests/components/run/service.test.ts` 另覆盖：重置且上一轮缺 session 不失败、混合配置反方向、`start` 作为回退目标（继续/重置均保留 `[启动诉求原文]`）、`prompt.test.ts` 的 `includeExpertBlock` 缺省/显式行为与超限失败。测试落盘：`tests/components/http-gateway/run-review.test.ts`、`tests/components/run/service.test.ts`、`tests/components/run/prompt.test.ts`。

## 6 覆盖边界

- 不覆盖 confirm 的人工决策与取消（`SCN-0303`）、归档（`SCN-0304`）。
- 不覆盖 client 侧日志采集与压缩实现（属 client 仓库 v3 改造，另立工序）。
- 不覆盖 client 侧双契约 prepare/mount/collect 的实现（见 [确认通道补强 client 提案](../../../../../works/2026-11-19-confirm-channel-escalation/client-implementation-proposal.md)）。
- 不覆盖日志保留期与容量淘汰（`OQ-27`）。
- 不覆盖 `split` 节点的 task.db 上传（第二期）。
