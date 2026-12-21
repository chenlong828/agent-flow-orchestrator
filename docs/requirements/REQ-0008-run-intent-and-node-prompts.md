---
layer: requirements
module: workflow-execution
status: delivered
updated: 2026-12-21
req: REQ-0008
---

# REQ-0008 运行最初请求与节点历次提示词

## 1 场景叙述

研发人员排查一次运行（模型没按流程走、人工确认后续跑、回退重跑后行为不一致）时，在运行详情的节点弹层里查看该节点的「专家」Tab：能看到本次运行的**最初请求原文**，展开「调试 · 节点提示词」后按轮次看到该节点**每次实际下发的 prompt 原文**，包括人工确认续跑前后的两次下发与回退重跑后的新轮次。内容只读，不修改运行、不重跑、不重新组装 prompt。

## 2 价值

不做的话，「最初请求」只能去 client 的 task-space 翻 `intent.md`（由 start 节点模型写盘，可能尚未生成或被后续改写）；「这次到底给模型发了什么」只能下载会话日志或猜。节点为什么没按流程走、确认意见有没有进 prompt、回退重跑时进入原因写了什么，都没有稳定的服务端证据。

## 3 非目标

- 不做写操作：不编辑 prompt、不重跑、不导出、不删除；不提供 `visit` 过滤、分页、搜索或下载。
- 不把 `prompt` 放进 `RunNodeView` 或 `GET /runs/{id}` 的常规轮询负载。
- 不读取时重新 `composeNodePrompt`，不摘要、不截断；不改写历史 task。
- 不给 `task` 增加 `run_id`/`visit` 列，不做数据库迁移；本轮用 run 时间窗 + `run_node` 当前 task 锚点归属。
- 不复用会话 SSE 的实时 `kind:"prompt"` 事件作为历史证据；不改执行面契约。
- 不新增鉴权、脱敏或按用户隔离；端点权限与 run 详情一致。
- 不改 UI 代码；UI 侧由 `agent-flow-ui` 的 `REQ-0037` 承接。

## 4 约束

- `task` 表归 `CMP-scheduler`，是 prompt 的唯一权威与唯一写入口；`CMP-run-orchestrator` 只经 `SchedulerPromptRead.listTaskPrompts` 只读端口访问，不直连 store、不写 task。
- 「最初请求」的唯一来源是 `workflow_run.intent_markdown`；启动时冻结，与 start 节点 prompt 的 `[启动诉求原文]` 同源。
- 同一 `instance_id` 会被同一工作区的串行 run 复用，task 归属必须带 `run.created_at` → `run.finished_at`（active 到 `now`）时间窗；同工作区并发 run 由 `run_conflict` 阻止。
- 一条 item 对应一次实际下发；确认点续跑会替换 `run_node.task_id`，旧 task 必须保留在结果里。
- `prompt` 单条上限 1 MiB、`intentMarkdown` 上限 256 KiB；端点懒加载、不缓存，不进 5 秒轮询。
- 调试面允许 task 状态比 run 详情晚一拍，不在读取时做状态推断。
- 只读：调用前后 run/node/task 状态与 `updated_at` 不变。

## 5 影响场景

- `SCN-0309` 运行最初请求与节点历次提示词（新建）：`intentMarkdown`、visit 归属、确认点同 visit 多条、回退新 visit、连续 run 隔离、空列表与 404/400、只读。
- 复用 `SCN-0303` 的确认点续跑语义与 `SCN-0302` 的回退重跑语义，但不修改其断言（本需求只读，不改变运行序）。

## 6 澄清记录

| 日期 | 问题 | 结论 |
|---|---|---|
| 2026-12-11 | task 归属用时间窗还是加 `run_id`/`visit` 列 | 本轮用时间窗 + 锚点：不改表、补迁移；并发 run 出现时再改为持久化列 |
| 2026-12-11 | 端点与 DTO 命名 | 采用 UI 提案默认值：`GET .../prompts`、`RunNodePrompt*`、`API-62`；后端评审如改名再同步 |
| 2026-12-11 | 是否把 `intentMarkdown` 放进 `RunSummary` | 不：列表与 5 秒轮询不需要，只在 `RunDetail` 返回 |
| 2026-12-11 | 是否复用会话 SSE 的 prompt 事件 | 不：只在实时流、会截断、不是历史证据 |
| 2026-12-21 | 同工作区并发 run 后的提示词归属 | 由 `REQ-0011` 取代时间窗方案：`task.run_id` + `run_node.task_id` 锚点；迁移 `0004` 回填，不再有 `run_conflict` |

## 7 状态

`delivered`（2026-12-11）：`SCN-0309` 的 `TC-RUN-033`～`036` 通过；OpenAPI、run/scheduler/http-gateway 规格与实现一致。

2026-12-21 后续：`REQ-0011` 允许同工作区重叠 run，提示词归属改按 `task.run_id`；本卡的时间窗非目标/约束由该需求取代。
