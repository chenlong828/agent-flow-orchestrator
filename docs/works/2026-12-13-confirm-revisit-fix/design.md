---
layer: works
module: run
status: active
updated: 2026-12-13
procedure: 2026-12-13-confirm-revisit-fix
level: P2
---

# 影响规格：确认节点重入与推进失败收敛

## 1 现状与根因确认

在 `abb36fb`（与本机 dev HEAD 一致）核对代码路径，与报告一致：

- `advance.ts#stepRejected` 用 `pathBetween(target, 被驳回节点)` 预建回退路径，`confirm` 自身在路径内，被写成 `queued`（`enter_reason={kind:"confirm_reject",fromVisit}`）。
- `advance.ts#stepConfirm` 只在 `existing === null` 时创建 `waiting_confirm`；已有 `queued` 行走 `return { type: "row" }`，落到 `stepNode` 的 `queued` 分支调用 `dispatch`。
- `dispatch-ops.ts#dispatchNode` 对 `expertId === null` 抛 `ValidationError`；此时 `results.ts` 已 `acceptResult` 并结算节点，异常冒到 HTTP → 400，client 重报 → `accepted=false`，运行停在 `running`。

状态机规格 §4.3 的意图是"目标为 `confirm` → `waiting_confirm`"，实现与规格不符；本工序把实现修回规格，并补上"结果已结算后推进失败"的兜底。

## 2 修改点

| 落点 | 改动 | 说明 |
|---|---|---|
| `src/components/run/advance.ts#stepConfirm` | `row.state === "queued"` 时先 `runtime.setNodeWaitingConfirm(run, node, row, {verdict:null,message:""})`，按 `visit` 重读，再走既有 `waiting_confirm`/`autoConfirm` 分支 | 保留 `enter_reason` 与轮次；`writeWaitingConfirm` 同时把 run 置 `waiting_confirm`（幂等） |
| `src/components/run/results.ts#settleRunTask` | 结果结算后 `advanceLocked` 抛错时 `runtime.finish(runId, "failed", {code:"advance_failed", message})`，不再向上抛 | 结果已接受，不能回 4xx 让 client 重报；失败转运行级错误并写入 `run.error`（API/UI 可见），释放活跃槽位；运行层不打 console（Q-23） |
| `src/components/http-gateway/respond.ts#errorResponse` | `AppError` 在返回前用 `console.error` 记录 `{code,status,message,requestId}`（错误边界例外，Q-23）；未分类异常维持原 `console.error` + 500 | 编排内部异常被映射成 4xx 时不再完全不可见 |

## 3 契约调整

- **执行面 `executor-http-v3` §4.2 `P-02`**：新增语义条款（第 10 条）——结果被接受后的服务端推进失败不回滚结果、不返回 4xx；run 记 `failed(advance_failed)`，`P-02` 仍返回 `200 {taskId, accepted:true}`。**请求/响应形状、状态码集合、错误码表均不变**；`advance_failed` 是 run 级 `error.code`，只出现在 `GET /runs/{id}`，不进执行面响应。
- **`CMP-run` §4.3**：明确回退预建的 `confirm` 行在重入时先转 `waiting_confirm`。
- **`CMP-run` §4.6**：新增"推进异常（结果已结算）"一行与运行级收敛说明。
- **`CMP-http-gateway` §3.3**：补错误日志口径（错误边界统一 `console.error` 记录 `AppError`，含 4xx）。
- 无数据库 schema/迁移、无新依赖、无模块切分或数据所有权变化。

## 4 组件间关系

不新增调用边与端口：`CMP-run` 仍只通过 `runtime`（`store`/`node-ops`）与 `scheduler` 工作；`CMP-http-gateway` 仍只把 `AppError` 映射成响应并在边界记录。`CMP-run` 冷路径属性不变。

## 5 替代方案与否决理由

1. **驳回时不预建确认节点行**（只预建执行节点）：会丢 `enter_reason`/`visit` 顺序，UI"被回退重跑"提示与 `confirm` 的轮次展示需要另造推断；改动落在回退遍历与视图两处，收益低于在进入点补一次状态推进。
2. **推进失败返回新状态码/字段（如 `settled_but_advance_failed`）**：需要 client 同步升级并改响应 DTO；当前 `accepted` 语义已足够表达"已结算、停止重报"，运行级错误另有 `GET /runs/{id}` 可读，结论是保持响应形状。
3. **只在 `errorResponse` 记日志、不收敛推进异常**：运行仍会卡在 `running` 并占实例槽位，故两项都做。

## 6 验证计划

| 验收项 | 用例 |
|---|---|
| 手工确认重入 | `TC-RUN-011`（`run-confirm.test.ts`） |
| `autoConfirm` 重入 | `TC-RUN-010`（`run-confirm.test.ts`） |
| 推进失败收敛与 ack | `TC-RUN-002`（`run-start.test.ts`） |
| `AppError` 日志 | `health.test.ts` 新增用例 |
| 回归 | `tests/components/http-gateway`、`tests/components/run` 全量 + `bun run typecheck`、`bun run docs:check`、`bun run quality:report` |
