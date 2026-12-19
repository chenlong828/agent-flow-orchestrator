---
layer: works
module: run
status: closed
updated: 2026-12-19
procedure: 2026-12-18-run-list-intent-preview
---

# P2 评审：运行列表提交内容预览

> 定级：P2；评审对象为本次 diff。裁决档位定义见 `arch-design-spec` 第 8 步。2026-12-19 用户要求按 UI 提案增加该接口变动，并于同日确认提交并推送。

## 1 结论

**通过（2026-12-19 用户确认提交并推送）**。blocker 0；decision 4 已落契约与测试；hold 3 已写明边界。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 字段名 `intentPreview`、长度 160 个 Unicode 码点（含末尾 `…`）、空/空白诉求为 `""`，沿用 UI 提案 | 改名 `intentSummary` 或改长度会与 UI 提案漂移，且需同步两端；当前字段形状已由 `REQ-0010` 冻结 | `REQ-0010`、run/http-gateway 规格、OpenAPI、`TC-RUN-037`～`040` |
| `D-02` | 在响应映射阶段由 `intentPreviewOf` 即时生成，不新增列、不缓存 | 预计算列会多一份需同步的真相；列表返回全文由 UI 截断会复制清洗规则并放大响应；当前列表查询已读取原文，适用响应期派生 | [`design.md`](design.md) §6；`CMP-run` §4.11 |
| `D-03` | 列表仍不返回 `intentMarkdown`；`RunDetail` 通过继承同时带 `intentPreview` 与完整原文 | 列表放全文会明显放大响应且违背 UI 提案「列表只拿摘要」；详情不放预览会造成两份不一致 | `TC-RUN-037`、OpenAPI `RunSummary`/`RunDetail`、`run-prompts.test.ts` 断言 |
| `D-04` | 数据库约束禁止 `intent_markdown` 为空串（`char_length >= 1`），可达的空预览来自纯空白历史行；纯函数仍对 `""` 返回 `""`；清洗后为空但原文非空时退回原文折叠空白；截断按字素边界 | 不改约束、不做数据回填；若把纯空白清洗成默认文案会违背「空预览不回落」；按码点直接截断可能拆开组合字符 | `intent-preview.ts`、纯函数测试、`TC-RUN-040`、`CMP-run` §4.11 |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 唯一来源与数据归属 | `RUN_COLUMNS` 已含 `intent_markdown`；`toRunSummary` 直接映射，未加列、未缓存、未新增组件/依赖 | 通过 |
| 列表/详情契约 | `TC-RUN-037`：列表项有 `intentPreview`、无 `intentMarkdown`；详情 `intentMarkdown` 与入参一致且 `intentPreview` 同源 | 通过 |
| Markdown 清洗与截断 | 纯函数测试覆盖标题/列表/引用/链接/行内代码/代码块/图片/粗斜体/删除线；`TC-RUN-038` 验证单行去标记与 300 字截到 160 码点 | 通过 |
| 过滤/分页不受影响 | `TC-RUN-039`：`workflowId`、`state`、`hidden` 过滤与 `limit/offset` 分页各自预览正确，`total` 与 `items` 顺序和全量列表一致 | 通过 |
| 空值与组合字符 | 纯函数测试 + `TC-RUN-040`：纯空白预览为 `""`、列表不带完整原文、代理对不出现孤立代理项、组合字符按完整字素保留 | 通过 |
| 既有断言与 OpenAPI | `service.test.ts`、`run-prompts.test.ts` 补列表含 `intentPreview`；`openapi.test.ts` 断言 `RunSummary.required`、`type`、`maxLength`、描述与 `RunDetail` 继承 | 通过 |
| 全量回归 | `bun run check`：类型检查通过；`506 pass / 1 skip / 0 fail`（61 个文件）；`docs:check` 22 个场景、索引最新 | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；新测试文件经 oxlint 0 warnings | 通过（`quality:gate` 仍因 7 项既有阈值 WARN 退出非零，本次未新增违规） |
| dev 运行时契约 | 3101 `/healthz` 返回 `ok/up`；`/openapi.yaml` 含 `intentPreview`；真实 `GET /runs` 响应带 `intentPreview` 且无 `intentMarkdown` | 通过 |
| 兼容与回滚 | 字段为加法，旧客户端忽略；无迁移、无新依赖；回退仅需回退代码与 OpenAPI 描述 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | UI 两行条目、空态占位、操作区排版与 UI 场景测试 | UI 是独立项目，按 `agent-flow-ui` 提案 §4 接入；后端已冻结字段契约 | `agent-flow-ui` `REQ-0039` |
| `H-02` | 列表每条即时清洗原文的 CPU 成本未压测 | 每条输出 ≤160 字符、最多 200 条；当前没有「大量 256 KiB 原文 × 200 条」的实测证据，按提案不做缓存；若真实延迟出现再评估预计算/缓存 | [`design.md`](design.md) §7、本工序 result |
| `H-03` | 摘要模型生成、全文搜索、按意图过滤 | 超出本需求；当前只解决列表定位，不做检索 | 后续需求另行立项 |

## 6 评审清单

- [x] 契约 diff 已写：`RunSummary.intentPreview`、`RunDetail` 继承、`API-44` 说明、OpenAPI 字段。
- [x] 兼容性：加法字段，旧客户端忽略；无迁移、无回滚脚本需求。
- [x] 数据所有权：`intent_markdown` 仍唯一来源，预览不落库；`CMP-run` 拥有生成规则，网关不重复清洗。
- [x] 测试计划已执行：4 条场景测试 + 纯函数测试 + 既有断言 + OpenAPI + 全量回归。
- [x] 无新增组件、无新第三方依赖、无新端点、无热路径或执行面契约变化。
- [x] 未改 UI 仓库；提交合并已由用户 2026-12-19 确认，UI 接入由 `agent-flow-ui` 后续完成。
