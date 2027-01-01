---
layer: design
module: workflow-orchestration
status: verified
updated: 2027-01-01
flow: FLOW-RUN-006
scenario: SCN-0309
domain: 工作流编排
valueStream: 工作流运行
title: 运行最初请求与节点历次提示词
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-scheduler
    path: src/components/scheduler/service.ts
    symbol: createScheduler
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.10 启动诉求与提示词历史（只读）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
  - path: docs/design/components/scheduler/spec.md
    heading: 3 公共契约
tests:
  - role: R1
    id: TC-RUN-033
  - role: R2
    id: TC-RUN-034
  - role: R3
    id: TC-RUN-035
  - role: N1
    id: TC-RUN-036
externalRefs: []
---

# 运行最初请求与节点历次提示词

## 1 场景与价值

研发人员排查一次运行时，在运行详情的节点弹层「专家」Tab 里看到本次运行的**最初请求原文**，并展开「调试 · 节点提示词」按轮次看到该节点**每次实际下发的 prompt 原文**。人工确认续跑会在同一轮产生第二次下发；回退重跑会产生新的轮次；更早的 task 即使被替换也要能看到。

结果：模型有没有收到诉求原文、人工意见有没有进 prompt、回退时进入原因写了什么，都有服务端原文可查，不依赖被改写过的 `intent.md`、被截断的实时事件或下载的会话日志。2026-12-29 补充：节点 prompt 组成可包含 `[初始资料]` 通用清单（图片 `read_image` 提示/附件路径提示，见 `CMP-run-orchestrator` §4.4/§4.15）；本场景只验证查询返回的下发原文，不改变 prompt 组成规则或附件/图片流程（见 `SCN-0307`）。

前置：运行已创建；要查的节点在启动时冻结的图快照里。查询只读，不改变运行状态。

## 2 入口

- HTTP 读：`GET /api/v1/runs/{id}` 的 `intentMarkdown`。
- HTTP 读：`GET /api/v1/runs/{id}/nodes/{nodeId}/prompts`（`API-62`）。
- 领域：`CMP-run-orchestrator.listNodePrompts` 经 `CMP-scheduler.listTaskPrompts` 只读取 task。
- 前提：`task.prompt` 由派发时 `composeNodePrompt` 写入，是唯一权威；「最初请求」来自 `workflow_run.intent_markdown`，启动时冻结。

## 3 运行序

流程定义：`FLOW-RUN-006`。

1. 启动运行：`POST /workflows/{id}/runs` 带 `intentMarkdown`；服务端把它写入 `workflow_run.intent_markdown`，并拼进 start 节点的 `[启动诉求原文]`。
2. 观察者打开详情：`GET /runs/{id}` 返回 `RunDetail`，其中 `intentMarkdown` 与启动入参逐字一致；列表 `GET /runs` 的摘要项不带该字段。
3. 观察者展开某节点的调试区：`GET /runs/{id}/nodes/{nodeId}/prompts`，服务端按 `task.run_id = runId` 取该 run 该节点的 task，再按 `run_node` 每轮当前 `task_id` 锚点归到 `visit`。
4. 普通节点：每个 `visit` 一条，`prompt` 与 `task.prompt` 原文一致；start 节点含 `[启动诉求原文]`，其余节点不含；带初始资料（图片或通用附件）的 run 各节点 `prompt` 含与启动绑定一致的 `[初始资料]` 通用清单原文（无初始资料时不出现）。
5. 确认点续跑：模型返回 `confirmation_request` → 节点 `waiting_confirm`；人工 `decide` 后续跑同一 session，服务端新建 task 并替换 `run_node.task_id`。查询返回**同一 `visit` 两条**：第 1 条是初始下发，第 2 条含 `[人工确认]`、问题与人的回答。
6. 回退重跑：review 判定 fail 后目标节点以 `visit+1` 重跑；查询返回 `visit` 升序的多条，新轮次 prompt 含 `[本次进入]`。节点 `resetContextOnReentry` 未开启时新轮次不含 `[专家]`；开启重置时新轮次同时含 `[专家]` 块（位于进入块之后、前有空行），两条 prompt 保留各自下发原文，差异可观察。
7. 超时/外部中断/人工暂停续跑（`REQ-0115`）：同一 task `attempt` 递增、`prompt` 仍为原 `task.prompt` 不变，仍只有一条 item，时间戳显示当前 attempt；`resumePrompt` 对应当前任务最近一次续跑提示词（无则为 `null`），续跑时携带/清空随 `task.resume_prompt` 更新；历史各 attempt 快照保留在 `task_attempt.resume_prompt` 不在列表展开。
8. 同一工作区重叠的两次 run：每次查询只含本次 run 的 task，不带另一 run 的历史。

失败路径：

- run 不存在 → `404 not_found`。
- `nodeId` 不在图快照 → `404 not_found`（拼错的 ID 不当成空结果）。
- `nodeId` 形状非法 → `400 validation_error`；非 GET 方法 → `404`。
- 节点在图中但从未派发（含 `confirm` 节点）→ `200`、`items: []`。
- 读接口只读：调用前后 run/node/task 状态与 `updated_at` 不变。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`RunDetail.intentMarkdown`、`RunNodePrompt*`、`listNodePrompts`。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.10 启动诉求与提示词历史（只读）：visit 归属、run 归属、原文与状态时序。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-43` 与 `API-62`、错误映射。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.9 运行编排 DTO：`RunDetail.intentMarkdown`、`RunNodePrompt`/`RunNodePromptList`。
- [`CMP-scheduler`](../../../../components/scheduler/spec.md) §3 公共契约：`SchedulerPromptRead.listTaskPrompts` 只读投影。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-033` | `GET /runs/{id}` 的 `intentMarkdown` 与入参一致、列表项不含该字段；start 节点 1 条且含 `[启动诉求原文]`、`prompt` 与下发原文一致；其余节点各 1 条且不含启动诉求块；时间戳为 ISO、响应不含 `sessionId`/`attemptId` |
| R2 | `TC-RUN-034` | 确认点续跑后同一 `visit` 返回 2 条：第 1 条为初始下发，第 2 条 `taskId` 为新 task、含 `[人工确认]`/问题/意见；`run_node.task_id` 已替换但第 1 条不丢；同 visit 按 `createdAt` 升序 |
| R3 | `TC-RUN-035` | review fail 后目标节点返回 `visit: [1, 2]`，第 2 条含 `[本次进入]` 且两条 prompt 不同；结束第一次 run 后同工作区再启动，第二次 run 只返回 1 条且含本次 task-space、taskId 与第一次不重叠 |
| N1 | `TC-RUN-036` | `confirm` 与图中未派发节点 `200 items: []`；图外节点与未知 run `404`；非法 nodeId `400`；`POST .../prompts` `404`；查询前后 run/node/task 状态与 `updated_at` 不变 |

补充用例（`REQ-0115`，2027-01-01，普通描述标题）：`RunNodePrompt.resumePrompt` 当前值/无提示词为 `null`、续跑不改写原 `prompt`、`attempt` 递增、历史 attempt 快照保留在 `task_attempt.resume_prompt`；断言见 `tests/components/http-gateway/run-interrupt.test.ts`「续跑提示词…与节点 prompt 追溯」与 `tests/components/scheduler/service.test.ts`「提示词历史返回原 prompt 与当前 resumePrompt，续跑不改写原 prompt」。

补充用例：`TC-RUN-045` 同工作区时间重叠的两个运行提示词互不串数据（`REQ-0011`）；`TC-RUN-056` 回退重入重置与继续的提示词历史差异——重置节点新 `visit` 的 prompt 含 `[本次进入]` 与 `[专家]`、继续节点只含 `[本次进入]` 不含 `[专家]`，且查询返回的原文与下发任务一致。测试落点：`tests/components/http-gateway/run-prompts.test.ts`；scheduler 端口测试在 `tests/components/scheduler/service.test.ts`；`RunDetail.intentMarkdown` 的组件级断言在 `tests/components/run/service.test.ts`；OpenAPI 结构在 `tests/components/http-gateway/openapi.test.ts`。

## 6 覆盖边界

- 不覆盖 UI 的节点弹层、「专家」Tab、Skill 面板与折叠/懒加载交互；这些由 UI 项目按 [`proposal.md`](../../../../../../agent-flow-ui/docs/works/2026-12-11-run-node-expert-request/proposal.md) 接入。
- 不覆盖按 `visit` 过滤、分页、搜索、下载与编辑；本轮端点只整包返回。
- 不覆盖 prompt 组成规则本身（`composeNodePrompt` 的专家块、进入原因、确认块），只证明读接口返回的是下发时原文；续跑提示词在 client 侧如何组装发送文本（固定模板/默认原 prompt）由 `af-client` `SCN-0001` 与 `WS-TC-0129` 覆盖。
- 不覆盖 `task` 持久化 `visit`；run 归属已由 `task.run_id` 支持，`visit` 仍由 `run_node.task_id` 锚点归属。
- 不覆盖鉴权、脱敏与按用户隔离；端点权限与 run 详情一致。
