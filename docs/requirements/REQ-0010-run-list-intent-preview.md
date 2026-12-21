---
layer: requirements
module: run
status: delivered
updated: 2026-12-19
req: REQ-0010
---

# REQ-0010 运行列表提交内容预览

## 1 场景叙述

研发人员在「运行实例」列表浏览同一工作流的多次运行时，每条运行在第一行看到本次提交内容的**单行纯文本预览**（由启动诉求原文生成），据此分辨各次运行在做什么，再打开具体运行的详情查看完整原文。列表仍是一次 `GET /runs` 请求，每项自带预览，不为每一行再查详情。

## 2 价值

当前 `RunSummary` 只带运行 ID、工作流/版本、执行节点、当前节点、状态、耗时与开始时间。同一工作流多次运行时，列表无法分辨各自在跑什么；启动诉求原文虽已持久化在 `workflow_run.intent_markdown`，但只在 `RunDetail.intentMarkdown` 返回。没有列表预览，用户只能逐条打开详情，或在 UI 侧为每行发 `GET /runs/{id}`（N+1）或把整段原文塞进列表。

## 3 非目标

- 不改 `RunDetail.intentMarkdown` 的完整原文语义，也不让详情依赖预览。
- 不改变 `GET /runs` 的端点、方法、查询参数、分页、状态/可见性过滤、排序、`total` 或错误码。
- 不做数据库迁移，不新增表/列，不把预览持久化为第二个真相。
- 不在列表返回完整 `intentMarkdown`；不做前端 N+1。
- 不做摘要生成（模型/LLM）、全文检索、搜索、按意图过滤或缓存。
- 不修改 `agent-flow-ui` 的两行条目、样式或测试；UI 由独立项目按本契约接入。
- 不包含 UI 的服务端分页器、节点弹层或提示词历史。

## 4 约束

- 唯一来源是 `workflow_run.intent_markdown`（启动时冻结，≤256 KiB）；预览是只读派生，不落库、不缓存、不访问网络。
- 预览为单行纯文本，≤160 个 Unicode 码点（含末尾省略号）；清洗 Markdown 结构标记，图片与链接保留可读文字，代码块内容按纯文本保留；连续空白折叠为一个空格。原文为空或只有空白时返回 `""`，不回落默认文案；清洗后为空而原文非空时退回原文折叠空白。
- 超长时按字素边界截断并追加 `…`，不切分代理对与组合字符；总长不超过 160 个码点。
- `RunSummary` 增加的 `intentPreview` 是必填字段；`RunDetail` 因继承同时拥有 `intentPreview` 与 `intentMarkdown`，两者同源。旧客户端忽略新字段；新 UI 看到字段缺失时显示占位，不回调详情。
- 不改组件切分、依赖方向、数据所有权（`workflow_run` 仍归 `CMP-run-orchestrator` 唯一写入口）、热路径与执行面契约；不新增依赖。
- 生成规则只在 `CMP-run-orchestrator` 一处实现；HTTP 传输与 OpenAPI 只映射字段，不复制清洗逻辑。

## 5 影响场景

- 新建 `SCN-0311` 运行列表提交内容预览：`TC-RUN-037`～`TC-RUN-040`（3 正 1 反），覆盖列表预览与详情原文同源、Markdown 清洗与 160 码点截断、多运行过滤/分页各自预览、空白/组合字符边界。
- 不改 `SCN-0308` 的可见性/分页、`SCN-0309` 的 `intentMarkdown` 与提示词历史断言；只补列表含 `intentPreview` 的断言。
- 不新增端点，`API-44` 的请求与错误语义不变；OpenAPI `RunSummary` 结构扩展。

## 6 澄清记录

| 日期 | 问题 | 结论 |
|---|---|---|
| 2026-12-18 | 列表如何展示提交内容 | 列表只拿摘要：`RunSummary` 新增 `intentPreview`，不新增端点，不做前端 N+1（UI 提案 §2） |
| 2026-12-18 | 是否做数据库迁移/预计算摘要 | 不做：`intent_markdown` 已有且列表查询已读取，只在响应映射阶段生成 |
| 2026-12-18 | 预览长度与格式 | ≤160 个 Unicode 码点（含末尾 `…`），单行纯文本、无 Markdown 结构标记；空诉求 `""`；不是完整内容的第二真相 |
| 2026-12-18 | 详情是否保留完整原文 | 保留；`RunDetail.intentMarkdown` 不变，因继承 `RunSummary` 同时带 `intentPreview`，属于兼容增量 |
| 2026-12-19 | 后端实施授权 | 用户要求按 UI 提案增加该接口变动；后端先后端实施，UI 接入由 UI 仓库后续完成 |

## 7 状态

`delivered`（2026-12-19）：`SCN-0311` 的 `TC-RUN-037`～`TC-RUN-040` 通过；OpenAPI、run/http-gateway 规格与实现一致。实现与验证记录见工序 [`2026-12-18-run-list-intent-preview`](../works/2026-12-18-run-list-intent-preview/brief.md)。
