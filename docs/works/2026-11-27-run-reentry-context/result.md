---
layer: works
module: run
status: closed
updated: 2026-11-27
procedure: 2026-11-27-run-reentry-context
level: P2
---

# 结果：回退重跑的进入上下文收敛

## 1 结论

方案 A 已落地：节点被 `review` 判定 fail 或 `confirm` 驳回后回退重跑时，复用该节点上一轮 `run_node.session_id` 续跑同一 session；prompt 只保留任务头与 `[本次进入]`（写明第 N 次进入与驳回理由），不再拼 `[专家]` 块；Skill 集仍按节点专家的 `skillIds` 随任务下发。人工确认点续跑同规则去专家块。上一轮没有 session 视为不变量破坏，当前节点与 run 以 `session_missing` 失败，不新建 session。

`bun run check`：**458 pass / 1 skip / 0 fail**，`docs:check` 通过（18 个场景）；`bun run quality:report`：**违规 0 条**（仅报告 233 条）。

## 2 交付物

| 范围 | 落点 |
|---|---|
| 续跑来源 | [`entry.ts`](../../../src/components/run/entry.ts)：`resolveReentrySession` 取同节点 `visit-1` 行的 `session_id`；`resolveEntry` 带回 `visit` |
| 派发 | [`dispatch-ops.ts`](../../../src/components/run/dispatch-ops.ts)：无显式 `resumeSessionId` 时解析上一轮 session；缺失走 `failMissingSession`；prompt 组装抽到 `composeDispatchPrompt` |
| prompt | [`prompt.ts`](../../../src/components/run/prompt.ts)：`entry` 或 `confirmation` 存在时跳过专家块；进入块写「本节点第 N 次进入（被回退重跑）」 |
| 人工确认续跑 | 同上，`confirmation` 分支不再拼专家块 |
| 测试 | `tests/components/run/prompt.test.ts`、`tests/components/run/service.test.ts`、`tests/components/http-gateway/run-signals.test.ts`、`run-review.test.ts`、`run-confirm.test.ts`、`tests/helpers/run.ts` |
| 规格 | `run/spec.md` §2/§4.4/§4.5/§4.6/§4.9、`executor-http-v3.md` `TaskRequest.resumeSessionId`/`C-15` |
| 场景 | `SCN-0302`、`SCN-0303` 运行序与断言；`_index.md` 重新生成 |
| 需求 | [`REQ-0005`](../../requirements/REQ-0005-run-reentry-context.md) |

## 3 验证记录

- 回退：`review fail` 后目标节点与 review 节点分别以 `session-n2-v1`、`session-review-v1` 续跑；回退 prompt 含「第 2 次进入」，不含 `[专家]`；`skillIds` 与首轮一致。
- 人工驳回：`confirm` 驳回后目标节点以 `session-n1-v1` 续跑；prompt 含人工驳回文案，不含 `[专家]`。
- 缺失 session：目标节点行 `failed(session_missing)`、run `failed(session_missing)`，不再入队。
- 确认续跑：agent/review 的 pass/reject 续跑 prompt 均不含 `[专家]`，仍含 `[人工确认]` 与决定/意见。
- 首次进入回归：prompt 仍含 `[专家]`、无 `[本次进入]`。
- 全量：`bun run check`、`bun run quality:report`、`bun run docs:check` 均通过；postgres 使用本机 `127.0.0.1:54330`。

## 4 偏差与说明

- 用户裁决「上一轮不可能没有 session」→ 未做新建 session 降级，改为显式失败；新增 `session_missing` 失败路径与单测。
- 用户裁决「不用加 task-space 提示，直接说第二次进入」→ 进入块用「第 N 次进入」表达，未追加文件优先级文案。
- `tests/helpers/run.ts` 的 `completeNextTask` 现在自动回传 `sessionId`，与真实 client 行为一致；专门验证「结果未带 sessionId 保持 null」的用例仍用手工 `reportTask`，不受影响。
- 未改数据库 schema、HTTP 产品契约、调度器、UI 与超时续跑。

## 5 遗留

| 项 | 说明 | 去向 |
|---|---|---|
| 历史 run 的 null session | 部署前已存在的未终态行若没有 session，回退会按 `session_missing` 失败；不回填、不迁移 | 记录在 `review.md` Hold；如需兼容另立工序 |
| session 与 task-space 不一致 | 续跑保留旧 session 上下文，上游重跑后以 task-space 当前文件为准；本次未加 prompt 提示（用户裁决） | 残余风险，记录在 `review.md` |
| UI | 无需改动；`RunNodeView` 不暴露 `sessionId`，运行轨迹不受影响 | 无动作 |
