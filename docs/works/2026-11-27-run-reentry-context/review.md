---
layer: works
module: run
status: closed
updated: 2026-11-27
procedure: 2026-11-27-run-reentry-context
level: P2
---

# 交付前自审：回退重跑的进入上下文收敛

> 说明：本文件是交付前自审，不是独立评审上下文；结论按 `arch-design-spec` 第 8 步四档。

## 1 结论

**通过**：无 blocker；3 条 decision now 已落文档与测试；2 条 hold 已转 `plan/open-questions.md`。

## 2 Blocker

无。

## 3 Decision now

| # | 决定 | 落点 | pinning test |
|---|---|---|---|
| `D-01` | 回退重跑续跑同节点上一轮 `session_id`；上一轮没有 session 视为不变量破坏，节点与 run 以 `session_missing` 失败，不新建 | `dispatch-ops.ts#failMissingSession`；`run/spec.md` §2/§4.5/§4.6；`REQ-0005` §4 | `service.test.ts`「回退重跑上一轮没有 session 时 run 失败，不新建 session」 |
| `D-02` | 人工确认续跑与回退重跑同规则：prompt 不再拼 `[专家]` 块；`[人工确认]` / `[本次进入]` 是唯一增量 | `prompt.ts#composeNodePrompt`；`run/spec.md` §4.4/§4.9；`executor-http-v3` `C-15` | `prompt.test.ts`「人工确认续跑不再拼专家块」；`run-signals.test.ts` 四处 `not.toContain("[专家]")`；`run-review.test.ts` `TC-RUN-006` 与 `run-confirm.test.ts` `TC-RUN-011` 的续跑断言 |
| `D-03` | 进入块直接写「本节点第 N 次进入（被回退重跑）」，不追加 task-space 提示 | `prompt.ts#entryBlock`；`run/spec.md` §4.4；`REQ-0005` §6 | `prompt.test.ts`「回退重跑声明第几次进入」 |

## 4 Verified sound

| # | 查了什么 / 怎么查 | 结果 |
|---|---|---|
| `V-01` | 首次进入是否仍注入专家块 | `prompt.test.ts`「review prompt 仍保留任务头、task-space 与专家块」与「专家块输出 Markdown 职责范围」通过 |
| `V-02` | Skill 集是否仍按节点专家下发 | `service.test.ts` 回退用例断言 `retry.skillIds === firstN2.skillIds`；confirm 用例同样断言 |
| `V-03` | 回退路径上的 review 是否续跑自己的上一轮 session | `service.test.ts` 回退用例在 n2 第二次成功后断言 review 重入 `resumeSessionId === "session-review-v1"` |
| `V-04` | `enter_reason` 指针与理由单一来源是否被破坏 | 未改 `advance.ts#stepRejected` 与 `entry.ts#resolveEntry` 的指针语义；回退用例仍断言 `enterReason` 指针与理由正文回查 |
| `V-05` | 是否新增 schema / 产品 API / 调度器字段 | `git diff` 无迁移、无 OpenAPI 产品字段、无 `TaskRequest` 字段新增；仅复用既有 `resumeSessionId` |
| `V-06` | 超时续跑是否受影响 | `service.test.ts` 超时续跑用例与 `run-signals.test.ts` `TC-RUN-018` 通过；`resumeTask` 未改 |
| `V-07` | 调度器 / client / UI 是否需要同步改 | 调度器只透传既有字段；client 已按 `C-15` 实现 `session/resume`；`RunNodeView` 不暴露 `sessionId`，UI 无感 |
| `V-08` | 首轮与回退轮次上限、驳回理由截断 | `run-review.test.ts` `TC-RUN-007` 通过；`prompt.ts` 的 300 字截断未改 |

## 5 Hold

| # | 项 | 为什么不阻塞 | 去向 |
|---|---|---|---|
| `H-01` | 历史未终态 run 的 `run_node.session_id` 为空时，回退会按 `session_missing` 失败 | 新代码只对「本次变更后仍缺 session」的行生效；用户明确该场景不应出现，按不变量破坏暴露 | `OQ-42` |
| `H-02` | 续跑保留旧 session 上下文，上游重跑后 task-space 可能已变化，模型可能基于旧上下文继续 | 用户裁决本次不加提示；进入块已写明重跑轮次；task-space 仍是运行文件唯一来源 | `OQ-43` |

## 6 验证命令

- `bun run check`：458 pass / 1 skip / 0 fail；`tsc --noEmit` 通过；`docs:check` 18 个场景通过。
- `bun run quality:report`：违规 0 条；仅报告 233 条；工具健康 8/8。
- 本机 PostgreSQL：`127.0.0.1:54330`（`.env` 的 `DATABASE_URL`）；测试库按 pid 隔离。

## 7 反对意见与残余风险

- 反对「无 session 即失败」的意见成立：会让一个原本能跑的回退直接终止。当前按用户裁决执行，且把失败码与节点状态都落库，避免静默重跑；若真实环境出现历史空 session，按 `OQ-42` 再评估兼容。
- 残余风险 `H-02` 不由测试消除；只能靠真实运行的反馈验证。若出现「模型按旧上下文覆盖新文件」，再考虑进入块提示或按文件差异刷新。
