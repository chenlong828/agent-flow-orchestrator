---
layer: works
module: run
status: closed
updated: 2026-12-13
procedure: 2026-12-13-confirm-revisit-fix
level: P2
---

# 结果：确认节点重入与推进失败收敛

## 1 结论

事故报告的两个缺陷已在 `agent-flow-orchaster` 修复并验证：

- **确认节点重入**：回退重跑把 `confirm` 预建为 `queued` 后，`stepConfirm` 在进入时把它推进为 `waiting_confirm`；第二次确认正常等待，`pass` 后收敛到 `end`。`autoConfirm=true` 时同一路径自动通过。
- **推进失败可见性**：结果已接受后的推进异常收敛为 `run.failed(advance_failed)` 并写入 `run.error`，`P-02` 仍返回 `accepted=true`，client 不重报；`errorResponse` 对 `AppError`（含 4xx）在错误边界记录日志。

无 schema/迁移、无新依赖、无模块切分或数据所有权变化；执行面 `P-02` 响应形状与状态码不变。报告 §7 的 hundsun-demo 现场数据处置按用户确认**本轮不做**，发版另行安排。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-run` | `advance.ts#stepConfirm`：预建 `queued` 行先推进为 `waiting_confirm`（保留 `enter_reason`）；`results.ts#settleRunTask`：推进异常收敛为 `advance_failed` |
| `CMP-http-gateway` | `respond.ts#errorResponse`：`AppError` 在错误边界用 `console.error` 记录 `code`/`status`/`message`/`requestId` |
| 测试 | `run-confirm.test.ts`：`TC-RUN-010`/`TC-RUN-011` 扩展到重跑完成后再进入确认节点；`run-start.test.ts`：`TC-RUN-002` 扩展到推进失败 ack；`health.test.ts`：`AppError` 日志用例；`tests/helpers/run.ts`：`overwriteRunGraph` |
| 文档 | `run/spec.md` §4.3/§4.6；`http-gateway/spec.md` §3.3；`executor-http-v3` §4.2 第 10 条；`SCN-0301`/`SCN-0303` 与场景索引 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| 修复前复现 | `reportTask` 返回 400（`graph.nodes.n3.expertId 不合法`），`run=running`，`confirm visit=2=queued`；与报告 §4 一致 |
| 修复后同名用例 | `run=waiting_confirm`，`confirm visit=2=waiting_confirm`、`taskId=null`、`enter_reason=confirm_reject`；`pass` 后 `run=done(succeeded)` |
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 494 pass / 1 skip / 0 fail（59 文件，4858 断言） |
| `bun run docs:index` + `bun run docs:check` | 21 个场景，索引最新 |
| `bun run quality:report` | HARD 违规 0 条；工具健康 8/8；244 条仅报告 |
| `bun run quality:gate` | 因 7 项存量 WARN 退出 1（`run/types.ts` 导出数、`workflow_run` 列宽等，均不在本 diff 文件内）；按 playbook 存量基线清零前不接入门禁 |
| dev 服务 | 监听器已 reload orchaster（`watch.log` 12:50Z）；`/healthz` 200 `{"status":"ok","database":"up"}`；`/openapi.yaml` 200（本工序未改 OpenAPI） |

## 4 现场与后续

- hundsun-demo 运行 `01a26d55-…` 仍卡在 `running`；用户确认本轮不处置，按报告 §7 由运维在备份后择一执行（改库恢复确认点 / 取消运行）。
- 需要把本修复发到 hundsun-demo（单独打 orchaster 修复包）后，"人工确认后驳回"才不再卡死；发版与冒烟不在本工序。
- `H-02`：推进失败只落 `run.error`，未进服务端日志；若后续需要，另立工序在组合根注入日志端口。

## 5 结论落点

- 组件规格：`docs/design/components/run/spec.md` §4.3/§4.6、`docs/design/components/http-gateway/spec.md` §3.3
- 契约：`docs/design/contracts/executor-http-v3.md` §4.2
- 场景：`SCN-0301`、`SCN-0303`
- 评审： [`review.md`](review.md)（通过；decision 2 已落测试，hold 3 已转出）
