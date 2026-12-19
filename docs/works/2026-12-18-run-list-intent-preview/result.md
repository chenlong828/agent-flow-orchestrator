---
layer: works
module: run
status: closed
updated: 2026-12-19
procedure: 2026-12-18-run-list-intent-preview
level: P2
---

# 结果：运行列表提交内容预览（后端）

## 1 结论

UI 提案的加法契约已在后端落地：

- `RunSummary` 新增必填字段 `intentPreview`：由 `workflow_run.intent_markdown` 在响应映射阶段生成单行纯文本预览，≤160 个 Unicode 码点（含末尾 `…`）；空/空白诉求为 `""`。
- `RunDetail` 通过继承同时返回同源 `intentPreview` 与完整 `intentMarkdown`；列表仍不返回完整原文。
- 不新增端点、查询参数、错误码、数据库迁移、组件或依赖；`API-44` 的过滤、分页、排序与 `total` 不变。

UI 可在 `agent-flow-ui` 按提案接两行条目；后端契约已冻结，命名/长度如需调整需先同步 UI 与本文件、规格。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-run` | 新增纯函数 `src/components/run/intent-preview.ts`（`intentPreviewOf`、`INTENT_PREVIEW_MAX_CHARS`）；`RunSummary.intentPreview` 类型与 `toRunSummary` 映射；`detailOf` 自动继承 |
| `CMP-http-gateway` | OpenAPI `RunSummary.required`/`properties.intentPreview`（`string`、`maxLength: 160`）、`API-44` 说明；无端点/schema/path 计数变化 |
| 文档 | 新增 `REQ-0010`、`SCN-0311`、本工序 brief/design/review/result；更新 run/http-gateway 规格、场景索引、roadmap |
| 测试 | 新增纯函数测试 7 条、场景 `TC-RUN-037`～`040`；`service.test.ts` 与 `run-prompts.test.ts` 补列表预览断言；`openapi.test.ts` 补字段结构断言 |
| UI | 本仓库不改 UI；交接即 UI 提案 §4 与 `SCN-0311` 契约 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 506 pass / 1 skip / 0 fail（61 个文件，5111 个 expect） |
| `bun run docs:index` / `docs:check` | 22 个场景，索引最新 |
| `bun run quality:report` | 违规 0 条；工具健康 8/8；新测试文件 oxlint 0 warnings |
| `bun run quality:gate` | 因 7 项既有阈值 WARN 退出非零；本次未新增违规（详见 §5） |
| dev 服务 | 3101 `/healthz` → `{"status":"ok","database":"up"}`；watcher 已 reload |
| 运行时契约 | `/openapi.yaml` 的 `RunSummary` 含 `intentPreview`（required、string、maxLength 160）；真实 `GET /runs` 响应带 `intentPreview` 且无 `intentMarkdown` |

场景测试：

| ID | 覆盖 |
|---|---|
| `TC-RUN-037` | 列表项预览与详情完整原文同源；列表无 `intentMarkdown` |
| `TC-RUN-038` | Markdown 结构清洗为单行纯文本；300 字诉求截到 160 码点并以 `…` 结尾 |
| `TC-RUN-039` | 多运行与 `workflowId`/`state`/`hidden` 过滤、分页各自预览正确，`total` 与顺序不变 |
| `TC-RUN-040` | 纯空白历史行预览为 `""`；列表不带完整原文；代理对与组合字符不切坏 |

纯函数测试（`tests/components/run/intent-preview.test.ts`）覆盖：空/空白、标题/列表/引用/链接/行内代码/代码块/图片/粗斜体/删除线清洗、清洗后为空回落、160 码点边界、代理对与组合字符。

## 4 结论落点

| 内容 | 落点 |
|---|---|
| 需求 | [`REQ-0010`](../../requirements/REQ-0010-run-list-intent-preview.md)，`delivered` |
| 场景 | [`SCN-0311`](../../design/scenarios/workflow-orchestration/workflow-execution/run-list-intent-preview/scenario.md)，`verified` |
| 契约 | [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.1/§5.9 |
| 组件规格 | [`run/spec.md`](../../design/components/run/spec.md) §2/§3/§4.11/§6 |
| 实现 | [`intent-preview.ts`](../../../src/components/run/intent-preview.ts)、[`store-view.ts`](../../../src/components/run/store-view.ts)、[`types.ts`](../../../src/components/run/types.ts) |
| 设计 | [`design.md`](design.md) |
| 评审 | [`review.md`](review.md)，blocker 0 / decision 4（已落测试）/ hold 3 |
| 排期 | [`roadmap.md`](../../plan/roadmap.md) 近期完成 |

## 5 偏差与待办

- **P2 合并门**：设计、实现与验证已完成；2026-12-19 用户确认提交并推送。
- **空诉求的可达形态**：`workflow_run_intent_markdown_check` 要求 `char_length >= 1`，数据库不存在字面空串；本实现与测试以纯空白历史行验证空预览，纯函数同时覆盖 `""`。
- **quality:gate 存量 WARN**：7 项 WARN 均为既有阈值指标（`run/types.ts` 导出数、单文件 import、`routes/run.ts` 函数数与路由分支、`run-config.ts` 可选字段比例、`workflow_run` 列数、`run_node` 可空列比例），本次字段新增未改变这些文件的结构计数；`quality:report` 违规 0。
- **UI 两行条目**：待 `agent-flow-ui` 按提案 §4 实现；本仓库不修改 UI。
- **即时清洗的成本**：未做 200 条 × 256 KiB 原文的压测；按提案不缓存，若真实列表延迟出现再另立工序评估预计算/缓存（`H-02`）。
- **未纳入范围**：摘要模型生成、全文搜索、按意图过滤、鉴权/脱敏；端点权限与既有运行列表一致。
