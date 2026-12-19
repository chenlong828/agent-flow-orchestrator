---
layer: works
module: run
status: closed
updated: 2026-12-19
procedure: 2026-12-18-run-list-intent-preview
level: P2
---

# P2 影响规格：运行列表提交内容预览

> 评审对象是 UI 提案的加法契约。本文只写后端落点、契约 diff、生成规则与验证；UI 两行排版见 UI 提案 §4。

## 1 变更说明

一处加法，向后兼容，无数据库迁移：

| 契约 | 形状 | 数据来源 |
|---|---|---|
| A | `RunSummary.intentPreview: string` | `workflow_run.intent_markdown`（启动时冻结） |

`RunDetail` 继承 `RunSummary`，因此同时拥有 `intentPreview` 与既有完整 `intentMarkdown`。

不做：新增端点；`RunSummary` 返回 `intentMarkdown`；新增表/列/摘要缓存；前端 N+1；在 HTTP 层重复清洗逻辑；改 `RunDetail.intentMarkdown` 语义。

## 2 契约 diff

### 2.1 `CMP-run` 类型

```ts
type RunSummary = {
  // ...既有字段
  intentPreview: string; // 单行纯文本，≤160 个 Unicode 码点；空/空白诉求为 ""
};

type RunDetail = RunSummary & {
  intentMarkdown: string; // 完整原文，保持不变
  // ...既有字段
};
```

- `toRunSummary` 增加 `intentPreview: intentPreviewOf(row.intent_markdown)`；`detailOf` 通过 `toRunSummary` 自动继承。
- 新增内部纯函数文件 `src/components/run/intent-preview.ts`，导出 `intentPreviewOf(markdown: string): string` 与长度常量；不新增组件、不改依赖方向。
- `RUN_COLUMNS` 已包含 `intent_markdown`，列表查询不改 SQL。

### 2.2 `CMP-http-gateway`

- OpenAPI `RunSummary.required` 增加 `intentPreview`；`properties.intentPreview` 为 `string`、`maxLength: 160`，描述注明完整原文仍在 `RunDetail.intentMarkdown`。
- `RunDetail` 继续 `allOf` 继承，不重复定义字段。
- `API-44` 用途说明补每项含预览；端点、方法、查询参数、分页、过滤、错误映射均不变；端点/schema/path 计数不变。
- 运行编排 DTO 文档与 OpenAPI 保持同一字段形状。

### 2.3 生成规则

`intentPreviewOf` 必须满足：

1. 统一换行；去掉代码围栏；去掉标题、引用、列表、分隔线与表格分隔行前缀；去掉 HTML 标签、行内代码反引号、粗斜体/删除线与链接标记；图片与链接保留可读文字；代码块内容按纯文本保留。
2. 连续空白折叠为一个空格并 trim；清洗后为空而原文非空时退回原文折叠空白；原文为空或只有空白返回 `""`。
3. 超过 160 个 Unicode 码点时，按字素边界截到最多 159 个码点并追加 `…`，总长不超过 160；不切分代理对与组合字符。
4. 只读、无网络、无缓存；输出为单行纯文本。

## 3 数据归属与分层

- `workflow_run.intent_markdown` 仍是唯一来源；`intentPreview` 是响应映射阶段的只读派生，不落库、不成为第二真相。
- `CMP-run` 拥有生成规则；`CMP-http-gateway` 只做 DTO 映射，不复制清洗逻辑。
- 不新增组件、依赖、迁移或热路径；列表响应每条增加最多 160 个字符（UTF-8 最坏约 480 B，200 条约 96 KB），不增加请求数。

## 4 测试计划

| 层 | 测试 | 覆盖 |
|---|---|---|
| run 纯函数 | `tests/components/run/intent-preview.test.ts` | 空/空白、Markdown 清洗、图片/链接/粗斜体/链接、代码块、回落、160 码点截断、代理对与组合字符 |
| run 组件 | `tests/components/run/service.test.ts` | 列表含 `intentPreview`、不含 `intentMarkdown`；详情原文不变 |
| http-gateway | `tests/components/http-gateway/run-intent-preview.test.ts` 的 `TC-RUN-037`～`TC-RUN-040` | 列表预览与详情同源、Markdown/截断、过滤/分页/顺序、空白与组合字符、不带完整原文 |
| http-gateway 既有 | `tests/components/http-gateway/run-prompts.test.ts` | 补列表含 `intentPreview` 断言，保持列表不含 `intentMarkdown` |
| openapi | `tests/components/http-gateway/openapi.test.ts` | `RunSummary.required`/`type`/`maxLength`/描述；`RunDetail` 继承不重复 |

## 5 兼容与回滚

- 字段是加法：旧客户端忽略 `intentPreview`；新 UI 对缺失字段显示占位，不回调详情。
- 无迁移、无新依赖；回滚只需回退代码与 OpenAPI 描述，`workflow_run.intent_markdown` 不受影响。
- 列表响应体积每条最多增加 160 个字符；完整原文仍只在详情返回。

## 6 决策与被否决方案

| 方案 | 结论 |
|---|---|
| 响应映射阶段生成 `intentPreview`（本方案） | 采用：无迁移、无缓存、来源唯一 |
| 新增数据库列/预计算摘要 | 否决：多一份需同步的真相；当前列表查询已读取原文 |
| 新增 `/runs/previews` 或列表返回全文由 UI 截断 | 否决：多请求或响应变重；UI 本地清洗会复制一套规则 |
| UI 为每行查详情 | 否决：N+1；提案明确禁止 |
| 在 `RunDetail` 另存第二份预览 | 否决：继承 `RunSummary` 已足够，且必须同源 |

## 7 待定

- 字段名 `intentPreview`、长度 160、`""` 空值语义沿用 UI 提案；后端改名或改长度需先同步 UI，避免契约漂移。
- 列表每条在请求时清洗原文的 CPU 成本未压测；若真实数据出现「大量 256 KiB 原文 × 200 条」的列表延迟问题，再评估预计算或缓存；本轮按提案不做缓存。
