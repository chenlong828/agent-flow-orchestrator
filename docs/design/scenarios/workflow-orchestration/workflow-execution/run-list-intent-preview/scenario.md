---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-19
flow: FLOW-RUN-007
scenario: SCN-0311
domain: 工作流编排
valueStream: 工作流运行
title: 运行列表提交内容预览
entries:
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-run-orchestrator
    path: src/components/run/intent-preview.ts
    symbol: intentPreviewOf
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.11 列表提交内容预览（只读派生）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
tests:
  - role: R1
    id: TC-RUN-037
  - role: R2
    id: TC-RUN-038
  - role: R3
    id: TC-RUN-039
  - role: N1
    id: TC-RUN-040
externalRefs: []
---

# 运行列表提交内容预览

## 1 场景与价值

研发人员打开「运行实例」列表，同一工作流可能有多次运行，每条摘要第一行展示本次提交内容的**单行纯文本预览**，据此分辨每次运行在做什么，再打开具体运行的详情查看完整原文。列表仍只发一次 `GET /runs`，每项自带 `intentPreview`，不为每行再查详情。

结果：列表能区分「同一工作流的不同运行分别在跑什么」，用户可直接定位到目标任务；完整诉求原文仍只在详情返回，列表响应不因全文变重。

前置：运行已创建，启动诉求原文已冻结在 `workflow_run.intent_markdown`。

## 2 入口

- HTTP 读：`GET /api/v1/runs`（`API-44`）的 `RunSummary.intentPreview`。
- HTTP 读：`GET /api/v1/runs/{id}`（`API-43`）的完整 `intentMarkdown` 与继承的 `intentPreview`。
- 领域：`CMP-run-orchestrator.list` / `get` 经 `toRunSummary` 映射；预览生成纯函数 `intentPreviewOf`。
- 唯一来源：`workflow_run.intent_markdown`（启动时冻结，≤256 KiB），不新增存储。

## 3 运行序

流程定义：`FLOW-RUN-007`。

1. 启动运行：`POST /workflows/{id}/runs` 带 `intentMarkdown`；服务端把它写入 `workflow_run.intent_markdown`，并拼进 start 节点的 `[启动诉求原文]`。
2. 打开列表：`GET /runs` 的每条 `RunSummary` 带 `intentPreview`，由 `intentPreviewOf(intent_markdown)` 在响应映射阶段生成；列表仍不带完整 `intentMarkdown`。
3. 预览清洗：统一换行；去掉代码围栏、标题/引用/列表/分隔线/表格分隔行前缀、HTML 标签、行内代码反引号与粗斜体/删除线/链接标记；图片与链接保留可读文字，代码块内容按纯文本保留；连续空白折叠为一个空格，输出单行。
4. 长度规则：≤160 个 Unicode 码点（含末尾 `…`）；超长时按字素边界截到最多 159 个码点再追加 `…`，不切分代理对与组合字符。原文为空或只有空白时 `intentPreview` 为 `""`；清洗后为空而原文非空时退回原文折叠空白。
5. 打开详情：`GET /runs/{id}` 仍返回完整 `intentMarkdown`，并因继承 `RunSummary` 同时返回同源的 `intentPreview`。
6. 列表筛选与分页：按 `workflowId`、可重复 `state`、`hidden` 过滤及 `limit/offset` 分页时，每条返回各自的预览；`total`、`items` 数量与顺序不变。

失败路径：

- 不新增错误码；数据库异常沿用既有 `500` 映射。
- 旧客户端忽略新字段；新 UI 遇到字段缺失显示占位，不回调详情。
- 预览生成是只读纯函数，不写库、不缓存、不访问网络；读取调用前后 run 状态与 `updated_at` 不变。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`RunSummary.intentPreview` 与 `RunDetail` 的继承关系。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.11 列表提交内容预览（只读派生）：清洗、长度、空值与数据来源。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-44` 每项返回预览、列表不带完整原文。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.9 运行编排 DTO：`RunSummary` / `RunDetail` 字段。
- OpenAPI `RunSummary.required` 与 `properties.intentPreview`（`type: string`、`maxLength: 160`）。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-037` | 列表项 `intentPreview` 为单行纯文本摘要、不带 `intentMarkdown`；详情仍返回完整 `intentMarkdown` 且 `intentPreview` 与其同源 |
| R2 | `TC-RUN-038` | 含标题/列表/链接/行内代码/代码块的诉求生成单行纯文本并保留可读文字与代码内容；300 字诉求截到 160 个码点且以 `…` 结尾 |
| R3 | `TC-RUN-039` | 多条运行与分页、`workflowId`、`state`、`hidden` 过滤时每条返回各自预览；`total` 与 `items` 顺序与全量列表一致 |
| N1 | `TC-RUN-040` | 存量空白诉求预览为 `""`；列表响应不出现完整 `intentMarkdown`；超长代理对可正常截断、组合字符不被切坏 |

测试落点：`tests/components/http-gateway/run-intent-preview.test.ts`；纯函数在 `tests/components/run/intent-preview.test.ts`；既有列表断言在 `tests/components/run/service.test.ts` 与 `tests/components/http-gateway/run-prompts.test.ts`；OpenAPI 结构在 `tests/components/http-gateway/openapi.test.ts`。

## 6 覆盖边界

- 不覆盖 UI 的两行条目排版、空态文案、操作按钮与样式；由 `agent-flow-ui` 按 [`proposal.md`](../../../../../../agent-flow-ui/docs/works/2026-12-18-run-list-intent-preview/proposal.md) 接入。
- 不覆盖 UI 的 N+1 防护实现与字段缺失占位展示；后端只保证字段与语义。
- 不覆盖数据库迁移或预计算摘要：本轮不建列、不缓存。
- 不覆盖摘要模型生成、全文搜索、按意图过滤、编辑诉求、导出或下载。
- 不覆盖鉴权、脱敏与按用户隔离；端点权限与既有运行列表一致。
