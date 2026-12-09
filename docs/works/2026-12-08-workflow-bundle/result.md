---
layer: works
module: bundle
status: closed
updated: 2026-12-08
procedure: 2026-12-08-workflow-bundle
---

# 工序结果：工作流整体导出与导入

## 1 交付

- 新增 `CMP-bundle`（L2 编排，无表）：导出工作流图、节点绑定专家与专家装配的 Skill 原包；导入按 Skill → 专家 → 工作流顺序新建，名称/`slug` 冲突加后缀。
- `CMP-skill`：引入 `fflate`，把 `package.ts` 的 zip 读写从手写实现换到库；新增 `inspectPackage` / `importPackage`，导入保留包内版本与启停。
- `CMP-http-gateway`：新增 `GET /api/v1/workflows/{id}/bundle`（`API-59`）与 `POST /api/v1/workflows/import-bundle`（`API-60`，multipart）；OpenAPI 增补路径、operation 与 schema。
- 组合根与测试辅助：注入 `bundleService` / `skillImportService`；架构测试允许 `bundle → workflow/expert/skill` 与 `http-gateway → bundle`。
- 文档：更新 [`CMP-bundle`](../../design/components/bundle/spec.md)、[`CMP-skill`](../../design/components/skill/spec.md)、[`CMP-http-gateway`](../../design/components/http-gateway/spec.md)、[`architecture.md`](../../design/architecture.md)、场景 [`SCN-0104`](../../design/scenarios/workflow-orchestration/workflow-definition/workflow-bundle-migration/scenario.md) 与 [`REQ-0006`](../../requirements/REQ-0006-workflow-bundle-export-import.md)；另有 UI 对接说明 [`ui-handoff.md`](ui-handoff.md)。

## 2 验证

| 项 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 474 pass / 1 skip / 0 fail；475 tests，57 files |
| `bun run quality:report` | 违规 0；工具健康 8/8 |
| `bun run quality:gate` | 仍有 7 项存量 WARN（单文件导出/import/函数数、可选字段、路由分支、表列数/可空比例），本次未新增；新增的 `http-gateway` 扇出已修回 8 |
| `bun run docs:check` | 19 个场景，索引无 diff |
| `TC-WFB-001`～`004` | 通过（导出 zip、空环境导入、重复导入后缀、非法包/415） |
| Skill 回归 | 32 pass（草稿/保存/详情/文档/下载/种子/包构建） |
| OpenAPI | 50 path / 67 operation / `x-api-count=66` |

## 3 决策与偏差

- zip 库按用户确认改为 `fflate`，Skill 包与 bundle 共用；不再维护手写 zip 编解码。
- 导入失败不回滚、不做补偿/导入任务表；已创建资产保留，原错误直接返回。
- Skill 包读取保留路径、条目数/大小、`SKILL.md` 与 frontmatter 校验；data descriptor、声明大小、重复条目等 zip 级细节交给 `fflate`，属于已记录的放宽。
- 包内不存 `expertId`、digest、Skill 版本/描述；Skill 版本与描述以包内 `SKILL.md` 为准。
- 未改 DSL v1 端点、UI、运行编排或数据库 schema。

## 4 结论落点

- 组件：[`CMP-bundle`](../../design/components/bundle/spec.md) `active`；[`CMP-skill`](../../design/components/skill/spec.md) 增补包导入契约；[`CMP-http-gateway`](../../design/components/http-gateway/spec.md) 增补 `API-59`/`API-60`。
- 场景：`SCN-0104` `verified`；需求：`REQ-0006` `delivered`。
- 代码：`src/components/bundle/`、`src/components/skill/import.ts`、`src/components/skill/package.ts`、`src/components/http-gateway/routes/workflow.ts`、`src/main.ts`。
- 待办（未做）：大包流式/后台导入、单专家/单 Skill 独立导出、失败回滚或导入任务表；工序目录待归档到 `history/works/`。
