---
layer: works
module: run
status: closed
updated: 2026-12-11
procedure: 2026-12-11-run-node-prompt-observability
level: P2
---

# 工序：启动诉求与节点历次提示词（只读观测）

## 1 背景

UI 仓库提出接口更改请求
[`agent-flow-ui/docs/works/2026-12-11-run-node-expert-request/proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-11-run-node-expert-request/proposal.md)（UI `REQ-0037` / `SCN-0021`），当前状态「待后端确认」。UI 要在节点弹层「专家」Tab 展示两样只读内容：

1. **最初请求**：`workflow_run.intent_markdown` 已有，但 `RunDetail` 没有透出；UI 只能去 task-space 翻 `intent.md`，而该文件由 start 节点模型写盘，可能尚未生成或被后续改写。
2. **节点历次提示词**：每次派发都由 `composeNodePrompt` 生成并写入 `task.prompt`，但 HTTP 面只暴露 `taskId`。回退重跑产生新 `visit`，确认点人工回答会在同一 `visit` 再建一个 task 并替换 `run_node.task_id`，只 join 当前 `task_id` 会丢初始 prompt。

后端现状已核对：

- `workflow_run.intent_markdown` 非空、上限 256 KiB，`RUN_COLUMNS` 已读取，只是 `detailOf` 没有映射。
- `task` 表归 `CMP-scheduler`；`run_node.task_id` 是每轮当前 task 锚点，确认点续跑会替换旧 task，旧行保留。
- `CMP-run` 通过 `SchedulerHandle` 读调度器；`SchedulerPresenceRead` 已是「只读端口挂到 handle」的先例。
- 同一 `instance_id` 会被同一工作区的多次 run 复用，不能只按 `instance_id + node_id` 取 task。

## 2 范围

| 做 | 不做 |
|---|---|
| `RunDetail` 增加 `intentMarkdown`（不进入列表） | 把 `intent` 放入 `RunSummary` 或轮询负载 |
| 新增 `GET /runs/{id}/nodes/{nodeId}/prompts`（`API-62`）与 `RunNodePrompt*` DTO | 把 `prompt` 放进 `RunNodeView` / `GET /runs/{id}` |
| scheduler 新增只读端口 `SchedulerPromptRead.listTaskPrompts`（run 时间窗） | 改 `task` 表：不加 `run_id` / `visit` 列、不做迁移 |
| run 用 `run_node` 当前 task 锚点把 task 归到 `visit` | 读取时重新 `composeNodePrompt`、摘要或截断 prompt |
| UI 要求的语义：同一 visit 多条、visit 升序、同 visit 按 createdAt | `visit` 查询参数、分页、搜索、下载；缓存响应 |
| OpenAPI、组件规格、场景与测试 | 改 UI 代码；执行面契约；鉴权与脱敏策略 |

## 3 定级

**P2**：产品 REST 契约兼容扩展（新增只读端点 + `RunDetail` 加字段）、跨 `CMP-scheduler` / `CMP-run` / `CMP-http-gateway` 三个组件、新增一个内部只读端口；不改模块切分、数据所有权（`task` 仍归调度器，run 只经端口读）、分层依赖或热路径（调试冷路径，不进 5 秒轮询）。

设计见 [`design.md`](design.md)。

## 4 验收标准

1. `GET /runs/{id}` 响应含 `intentMarkdown`，与启动入参逐字一致；`RunSummary`（列表）不含该字段。
2. `GET /runs/{id}/nodes/{nodeId}/prompts` 按 `visit` 升序、同 `visit` 按 `createdAt` 升序返回该节点每次实际下发；`prompt` 与 `task.prompt` 原文一致。
3. 确认点续跑：同一 `visit` 返回 2 条，第 1 条是初始 prompt，第 2 条含 `[人工确认]` 与人工意见；旧 task 不因 `task_id` 被替换而丢失。
4. 回退重跑：`visit: [1, 2]`，第 2 条 prompt 含 `[本次进入]`；超时续跑仍只有 1 条、`attempt` 递增。
5. 同一 instance 的连续两次 run：第二次 run 的 prompts 不含第一次 run 的 task。
6. `confirm` 节点、从未派发的节点返回 `items: []`；run 不存在、nodeId 不在图快照返回 `404`；nodeId 形状非法返回 `400`；非 GET 走 `404`。
7. 只读：调用前后 run/node/task 状态与 `updated_at` 不变。
8. OpenAPI、HTTP/run/scheduler 规格、场景与实现一致；`bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` 通过。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-RNP-01` | design | global | REQ-0008、SCN-0309、P2 影响规格、契约形状 | 完成（2026-12-11） |
| `T-RNP-02` | change | scheduler | `TaskPromptView`/`SchedulerPromptRead`、时间窗查询、`listTaskPrompts`、fake 与契约测试 | 完成（2026-12-11） |
| `T-RNP-03` | change | run | `RunDetail.intentMarkdown`、`RunNodePrompt*`、`listNodePrompts`（visit 锚点归属） | 完成（2026-12-11） |
| `T-RNP-04` | change | http-gateway | `API-62` 路由、OpenAPI、schema 与计数 | 完成（2026-12-11） |
| `T-RNP-05` | verify | run/http-gateway | `TC-RUN-033`～`036`、OpenAPI 计数、字段形状 | 完成（2026-12-11） |
| `T-RNP-06` | docs | global | 场景 `verified`、规格、architecture/README 计数、review/result | 完成（2026-12-11） |

## 6 装载清单

- [`REQ-0008`](../../requirements/REQ-0008-run-intent-and-node-prompts.md)
- [`design.md`](design.md)
- `docs/design/components/run/spec.md`、`docs/design/components/scheduler/spec.md`、`docs/design/components/http-gateway/spec.md`
- `src/components/run/{types.ts,queries.ts,service.ts}`
- `src/components/scheduler/{types.ts,store.ts,service.ts}`
- `src/components/http-gateway/{routes/run.ts,openapi.yaml}`
- `tests/components/run/service.test.ts`、`tests/components/scheduler/service.test.ts`、`tests/components/http-gateway/run-prompts.test.ts`

## 7 关联

- UI 请求：[`proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-11-run-node-expert-request/proposal.md)
- 需求：[`REQ-0008`](../../requirements/REQ-0008-run-intent-and-node-prompts.md)
- 场景：`SCN-0309` 启动诉求与节点历次提示词
