---
layer: works
module: run
status: closed
updated: 2026-12-13
procedure: 2026-12-13-confirm-revisit-fix
level: P2
---

# 工序：确认节点驳回重跑后二次确认不弹（含推进失败可见性）

## 1 背景

事故报告 `~/productive/agent-flow/docs/reports/2026-12-13-confirm-revisit-bug.md`（外部仓库，只读输入）记录了 hundsun-demo 上运行 `01a26d55-f579-742e-b7ff-1ffefb643d98` 的确定性缺陷：

1. 人工驳回 `confirm` 节点后，`stepRejected` 把回退路径上所有节点（含确认节点自身）预建为 `queued`；
2. 重跑的 agent 任务成功后，`stepConfirm` 只对"没有既有行"的情况创建 `waiting_confirm`，对已存在的 `queued` 行原样返回；
3. 推进到派发分支，`dispatchNode` 因确认节点 `expertId=null` 抛 `ValidationError`，`POST /executor/tasks/{id}/result` 返回 400；任务其实已结算，client 重报得到 `accepted=false` 后丢弃结果；
4. 运行永久停在 `running`、确认节点 `queued`，UI 只在 `waiting_confirm` 渲染确认卡，第二次确认永远不弹；同工作区再发起运行得到 `409 run_conflict`。

报告 §6.2 另列三项配套加固（推进异常不留在 `running`、`AppError` 的 4xx 记日志、结果上报语义区分"已结算"与"推进失败"），2026-12-13 经用户确认与本缺陷同批处理；报告 §7 的线上数据处置（改库或取消运行）本轮**不做**。

## 2 范围

| 做 | 不做 |
|---|---|
| `advance.ts#stepConfirm`：进入确认节点时把预建的 `queued` 行推进为 `waiting_confirm` | 改回退路径的预建策略（保留 `enter_reason`、`visit` 顺序与 UI 的"被回退重跑"提示） |
| `results.ts#settleRunTask`：结果已结算后的推进异常收敛为 `run.failed(advance_failed)`，`P-02` 仍返回 `accepted=true` | 改调度器 `S-02`/结果接受语义；不改 client 仓库 |
| `respond.ts#errorResponse`：`AppError` 也在错误边界记录日志（含 4xx） | 引入日志框架/日志级别配置 |
| 回归测试：扩展 `TC-RUN-010`/`TC-RUN-011`（确认重入）、`TC-RUN-002`（推进失败）、`AppError` 日志用例 | 处理 hundsun-demo 上已卡住的运行；发版与线上冒烟 |
| 组件规格、契约 v3、SCN-0301/SCN-0303 与生成索引同步 | 改 UI 仓库、数据库 schema 或迁移 |

## 3 定级

**P2**：跨 `CMP-run` 与 `CMP-http-gateway` 两个组件、改运行失败语义并补充执行面契约 v3 `P-02` 的语义条款（响应形状与状态码不变）、无 schema/迁移/新依赖、无模块切分或数据所有权变化；`CMP-run` 在运行规格中属冷路径（节点结算时跑），不触碰热路径。

设计见 [`design.md`](design.md)。

## 4 验收标准

1. 手工确认流程：`reject` → 回退目标 `visit+1` 重跑完成 → 确认节点 `visit=2` 为 `waiting_confirm`、`taskId=null`、`enter_reason` 保留 `confirm_reject`，`run=waiting_confirm`，`GET /runs/{id}` 无新任务可领。
2. 第二次 `pass` 后推进到 `end`，`run=done(succeeded)`。
3. `autoConfirm=true`：`review` 驳回经回退路径重跑经过 `confirm` 时自动通过（`run_node.message="auto"`），继续派发 `review` 并收敛。
4. 结果已接受后推进异常：`P-02` 返回 `200 {accepted:true}`，`run=done(failed, advance_failed)`，已结算节点保持 `succeeded`，不占活跃槽位。
5. `AppError` 4xx 日志含 `code`/`status`/`message`/`requestId`；未分类异常仍只打一次 `error` 并返回 500。
6. `bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` 全部通过。
7. 文档：run/http-gateway 规格、`executor-http-v3` §4.2、SCN-0301/SCN-0303 与生成索引与实现一致。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-CRV-01` | design | global | P2 影响规格：修改点、契约 diff、替代方案与否决理由 | 完成（2026-12-13） |
| `T-CRV-02` | change | run | `stepConfirm` 推进预建 `queued` 行；扩展 `TC-RUN-010`/`TC-RUN-011` | 完成（2026-12-13） |
| `T-CRV-03` | change | run | `settleRunTask` 收敛推进异常；`TC-RUN-002` | 完成（2026-12-13） |
| `T-CRV-04` | change | http-gateway | `AppError` 日志；日志用例 | 完成（2026-12-13） |
| `T-CRV-05` | docs | global | 契约/规格/场景/索引同步；`result.md` 与 `review.md` | 完成（2026-12-13） |
