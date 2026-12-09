---
layer: works
module: bundle
status: closed
updated: 2026-12-08
procedure: 2026-12-08-workflow-bundle
level: P1
---

# 工序：工作流整体导出与导入

## 1 背景

用户 2026-12-08 提出：希望增加工作流、专家、Skill 的导出与导入能力，并明确按「一个工作流一个整体包」的方式迁移。

现状：

- 工作流已有 DSL v1 交换：`CMP-workflow.exportDsl` / `importDsl`，端点 `GET /workflows/{id}/dsl`、`POST /workflows/import`；但只导出图，节点上写的是目标库的专家 UUID，跨库导入时缺失专家会被清空（[`dsl.ts`](../../../src/components/workflow/dsl.ts)、[`workflow 规格`](../../design/components/workflow/spec.md)）。
- 专家持有有序 `skillIds`；Skill 以 slug 唯一、zip 包为内容真相、brief 存库。Skill 包可经 `SkillRead.getPackage` 原样读取（[`expert 规格`](../../design/components/expert/spec.md)、[`skill 规格`](../../design/components/skill/spec.md)）。
- 一条工作流的运行闭包 = 工作流图 + 节点绑定的专家 + 这些专家装配的 Skill；多个专家可共享同一个 Skill。
- Skill 的 zip 目前是手写实现（`node:zlib` + 自写中央目录），只导出 `buildSkillPackage` / `readSkillPackage`；新建固定 `v1.0`，不能原样导入既有包（[`package.ts`](../../../src/components/skill/package.ts)、[`draft-save.ts`](../../../src/components/skill/draft-save.ts)）。

因此需要一个独立于 DSL 的「工作流整体包」，在导出时收集闭包，在导入时按自然键重建资产，并处理名称冲突。为了不维护两套 zip 编解码，Skill 包的读写也一并重构到同一个库。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| 新增按工作流的整体导出/导入（zip） | 运行历史、产物、Harness、工具、工作区 |
| 包内包含工作流图、节点绑定的专家、专家装配的 Skill 原包 | 单专家/单 Skill 的独立导入导出 |
| 导入按 skill → expert → workflow 顺序新建，冲突加后缀 | 覆盖、复用、合并或增量同步已有资产 |
| 失败直接返回原错误；已创建资产保留，不自动回滚 | 导入任务表、断点续传、后台导入、失败补偿 |
| 新增 `CMP-bundle` 编排组件 | 改现有 DSL v1 端点语义 |
| 引入 `fflate`，把 Skill 包读写重构到该库 | 再引入其它第三方依赖 |
| 校验 manifest、闭包、包结构与分类后才写入 | UI 改动 |

## 3 已确认口径

| 问题 | 结论 |
|---|---|
| 这一期范围 | 只做工作流整体包 |
| 目标库已有同名工作流/专家或同 slug 的 Skill | 一律新建；名称/标识冲突自动加后缀，不修改已有资产 |
| slug 冲突 | 也加后缀，并按新 slug 重建 Skill 包 |
| 包格式 | 单个 zip：`manifest.json` + `skills/<key>.zip` 原样 Skill 包 |
| 包内引用 | 包内键 `e1` / `s1`，不写源库 UUID |
| zip 库 | `fflate`；Skill 包与 bundle 共用，读写都换 |
| 导入失败 | 不回滚；直接返回原错误，已创建资产保留 |
| 端点 | `GET /workflows/{id}/bundle`、`POST /workflows/import-bundle` |
| 限额 | bundle 512 MiB、专家 200、Skill 500 |

## 4 验收标准

1. 导出：对一个合法工作流导出 zip，包含 `manifest.json` 与闭包内全部 Skill 原包；manifest 不出现源库专家 UUID，节点以包内 `expertKey` 引用专家；专家顺序、Skill 顺序、启停状态、包内版本原样保留。
2. 导入到空环境：返回 201；工作流图、阶段/节点/边 ID、布局、viewport 与源一致；节点绑定到新建专家；专家装配顺序与 Skill 版本一致；Skill 包可下载且内容与源等价。
3. 重复导入：再次导入同一包返回 201；工作流、专家、Skill 名称自动加后缀，原有资产不被修改；响应列出最终名称与 slug。
4. 非法包：缺 `manifest.json`、未知字段、未知 `bundleVersion`、闭包缺专家/Skill、包路径越界、分类不存在，均返回 400 且不写入任何资产。
5. 中途失败：直接返回原错误，不回滚；已创建的 Skill/专家保留，调用方按列表清理；不新增导入任务表或补偿逻辑。
6. Skill 包读写重构后，现有 Skill 草稿、保存、详情、文档、下载、种子测试不回归；`fflate` 只作为运行时依赖引入。
7. 现有 DSL v1 的导出/导入行为不变；`bun run check`、`bun run quality:report`、`bun run docs:check` 通过。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-WFB-01` | design | bundle | 需求卡、场景草案、设计提案、`CMP-bundle` planned 规格 | 完成（2026-12-08） |
| `T-WFB-02` | design | bundle | P1 确认：组件、契约、端点、zip 库、失败语义、限额 | 已确认（2026-12-08） |
| `T-WFB-03` | change | skill | 引入 `fflate`；重构 `package.ts` 读写，保留路径/限额/`SKILL.md`/frontmatter 校验；更新 Skill 包测试 | 完成（2026-12-08） |
| `T-WFB-04` | change | skill | 新增 `inspectPackage` / `importPackage`（保留包内版本与启停） | 完成（2026-12-08） |
| `T-WFB-05` | change | bundle | 新组件：manifest、导出闭包、导入映射、冲突后缀、失败直接返回 | 完成（2026-12-08） |
| `T-WFB-06` | change | http-gateway | 两个端点、multipart、OpenAPI、错误映射、组件注入 | 完成（2026-12-08） |
| `T-WFB-07` | test | bundle | 组件/HTTP/往返/架构测试；登记 `TC-WFB-001`～`004` | 完成（2026-12-08） |
| `T-WFB-08` | docs | design | 更新 `architecture.md`、`skill/spec.md`、`http-gateway/spec.md`、场景转 `verified` | 完成（2026-12-08） |

## 6 装载清单

`docs/design/components/workflow/spec.md`、`docs/design/components/expert/spec.md`、`docs/design/components/skill/spec.md`、`docs/design/components/http-gateway/spec.md`、`docs/design/architecture.md`、`src/components/workflow/dsl.ts`、`src/components/workflow/service.ts`、`src/components/skill/package.ts`、`src/components/skill/draft-save.ts`、`src/components/skill/read.ts`、`src/components/expert/write.ts`、`src/components/http-gateway/routes/skill-drafts.ts`、`src/components/http-gateway/routes/workflow.ts`、`package.json`、`bun.lock`、`tests/components/workflow/`、`tests/components/skill/`、`tests/components/http-gateway/`。

## 7 关联

- 需求：[`REQ-0006`](../../requirements/REQ-0006-workflow-bundle-export-import.md)。
- 设计提案：[`proposal.md`](proposal.md)。
- 组件规格：[`CMP-bundle`](../../design/components/bundle/spec.md)。
- 场景：`SCN-0104` 工作流整体迁移（`verified`）。
- 结果：[`result.md`](result.md)。
- UI 对接：[`ui-handoff.md`](ui-handoff.md)。
- 既有 DSL 交换：`SCN-0103`；本工序不改其行为。
