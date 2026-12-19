---
layer: works
module: run
status: closed
updated: 2026-12-19
procedure: 2026-12-18-run-list-intent-preview
level: P2
---

# 工序：运行列表提交内容预览（后端）

## 1 背景

UI 仓库提案 [`agent-flow-ui/docs/works/2026-12-18-run-list-intent-preview/proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-18-run-list-intent-preview/proposal.md)（UI `REQ-0039`）要求后端拟新增 `REQ-0010`：列表能显示每条运行的提交内容摘要，定位具体在跑什么。

当前事实：

- UI 运行列表每条只显示运行 ID、工作流/版本、执行节点、当前节点、状态、耗时、开始时间与操作，同一工作流的多次运行无法分辨。
- 启动诉求原文已持久化在 `workflow_run.intent_markdown`（非空、上限 256 KiB），`RUN_COLUMNS` 已读取该列。
- `RunDetail.intentMarkdown` 已由 `REQ-0008` 提供；`RunSummary` 不带任何诉求信息，`GET /runs` 无法供列表展示。
- 提案已将后端契约定为：`RunSummary` 新增 `intentPreview: string`，由后端从 `intent_markdown` 生成单行，≤160 个 Unicode 码点；不新增端点、不做数据库迁移、不做前端 N+1。

需求卡见 [`REQ-0010`](../../requirements/REQ-0010-run-list-intent-preview.md)。2026-12-19 用户要求按该提案增加接口变动，本工序实施后端部分；UI 接入由 `agent-flow-ui` 后续完成。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| `REQ-0010`、`SCN-0311`、P2 影响规格与契约 diff | 改 UI 的两行条目、样式与场景测试 |
| `CMP-run` 新增纯函数 `intentPreviewOf`，`RunSummary.intentPreview` 映射 | 新增端点、查询参数、错误码或数据库迁移 |
| `CMP-http-gateway` OpenAPI `RunSummary` 字段与 `API-44` 说明 | 把完整 `intentMarkdown` 放回列表 |
| 场景 `TC-RUN-037`～`TC-RUN-040`、纯函数测试、既有断言同步 | 摘要模型生成、搜索、按意图过滤、缓存 |
| run/http-gateway 规格、场景索引、验证与评审记录 | 鉴权、脱敏、按用户隔离；改执行面契约 |

## 3 定级

**P2**：产品 REST 契约兼容扩展（`RunSummary` 加必填字段）、跨 `CMP-run` 与 `CMP-http-gateway` 两个组件；不新增组件/依赖/表/列，不改分层依赖、数据所有权或热路径。设计由 UI 提案定稿，影响规格见 [`design.md`](design.md)。

## 4 验收标准

1. `GET /runs` 每项含 `intentPreview`：单行纯文本、≤160 个 Unicode 码点（含末尾 `…`）、不带完整 `intentMarkdown`。
2. `GET /runs/{id}` 仍返回完整 `intentMarkdown`；因继承 `RunSummary` 同时返回同源 `intentPreview`。
3. Markdown 结构被清洗，图片/链接保留可读文字，代码块内容按纯文本保留；空/空白诉求为 `""`；超长按字素边界截断，不切分代理对与组合字符。
4. 多条运行与 `workflowId`/`state`/`hidden` 过滤、`limit/offset` 分页时，每条预览独立、`total` 与 `items` 顺序不变。
5. OpenAPI、run/http-gateway 规格、场景与实现一致；`bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` 通过。
6. dev 环境重启后 `/openapi.yaml` 已含 `RunSummary.intentPreview`，列表真实响应带该字段。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-RLIP-01` | design | global | `REQ-0010`、`SCN-0311`、brief、P2 影响规格 | 完成（2026-12-19） |
| `T-RLIP-02` | change | run | `intent-preview.ts` 纯函数、`RunSummary.intentPreview` 类型与映射 | 完成（2026-12-19） |
| `T-RLIP-03` | change | http-gateway | OpenAPI `RunSummary.intentPreview` 与 `API-44` 说明 | 完成（2026-12-19） |
| `T-RLIP-04` | verify | run/http-gateway | 场景 4 条、纯函数、既有断言与 OpenAPI 结构测试 | 完成（2026-12-19） |
| `T-RLIP-05` | docs | global | run/http-gateway 规格、场景索引、review/result、roadmap | 完成（2026-12-19） |

## 6 装载清单

- [`REQ-0010`](../../requirements/REQ-0010-run-list-intent-preview.md)
- [`design.md`](design.md)
- UI 提案：[`proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-18-run-list-intent-preview/proposal.md)
- `docs/design/components/run/spec.md`、`docs/design/components/http-gateway/spec.md`
- `src/components/run/{types.ts,store-view.ts,intent-preview.ts}`
- `src/components/http-gateway/openapi.yaml`
- `tests/components/run/service.test.ts`、`tests/components/run/intent-preview.test.ts`
- `tests/components/http-gateway/run-intent-preview.test.ts`、`tests/components/http-gateway/run-prompts.test.ts`、`tests/components/http-gateway/openapi.test.ts`
