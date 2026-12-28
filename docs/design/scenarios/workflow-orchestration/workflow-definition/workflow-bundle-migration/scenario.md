---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-27
flow: FLOW-WF-BUNDLE-001
scenario: SCN-0104
domain: 工作流编排
valueStream: 工作流定义
title: 工作流整体迁移
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-bundle
    path: src/components/bundle/service.ts
    symbol: createWorkflowBundleService
  - component: CMP-skill
    path: src/components/skill/import.ts
    symbol: createSkillImportService
  - component: CMP-workflow
    path: src/components/workflow/service.ts
    symbol: createWorkflowService
docs:
  - path: docs/design/components/bundle/spec.md
    heading: 3 公共契约
  - path: docs/design/components/workflow/spec.md
    heading: 3 公共契约
  - path: docs/design/components/expert/spec.md
    heading: 3 公共契约
  - path: docs/design/components/skill/spec.md
    heading: 3 公共契约
tests:
  - role: R1
    id: TC-WFB-001
  - role: R2
    id: TC-WFB-002
  - role: R3
    id: TC-WFB-003
  - role: N1
    id: TC-WFB-004
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: exportWorkflowBundle
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: importWorkflowBundle
    kind: openapi-operation
---

# 工作流整体迁移

## 1 场景与价值

工作流维护者把一条工作流导出为整体包，再在另一个环境导入，得到可直接运行的工作流、节点绑定的专家与专家装配的 Skill。结果：跨环境交付/演示/迁移不需要手工重建专家与技能，也不会因装配顺序、Skill 版本或启停状态不一致而改变运行行为。

与 `SCN-0103` 的区别：`SCN-0103` 只交换图，专家以 UUID 表示，导入缺失专家会被清空；本场景交换完整运行闭包，导入按包重建专家与 Skill。

## 2 入口

- HTTP 入口：`CMP-http-gateway` 的 `createHttpApp`。
- 领域入口：`CMP-bundle` 的 `createWorkflowBundleService`。
- 依赖入口：`CMP-workflow` 的 `createWorkflowService`、`CMP-skill` 的 `createSkillImportService`。

## 3 运行序

流程定义：`FLOW-WF-BUNDLE-001`。

1. 导出：`workflow.exportDsl` 取图并校验；按图收集专家，按专家收集 Skill 并去重；`skill.getPackage` 读原包；节点 `expertId` 换成包内 `expertKey`；节点 `resetContextOnReentry` 随图透传（缺省归一化为 `false`）；生成 `manifest.json` 与 `skills/<key>.zip`，返回 zip。
2. 传输：用户保存文件并在目标环境上传；系统外环节，不在本场景内。
3. 导入预检：校验 zip 结构、manifest 字段、闭包引用、专家/名称唯一性、Skill 包结构与分类；任一步失败返回 400，不写资产。
4. 导入写入：按 Skill → 专家 → 工作流的顺序创建；名称/`slug` 冲突自动加后缀；工作流创建前用 `workflow.validate` 复核映射后的图（旧包缺 `resetContextOnReentry` 按 `false` 归一化；非布尔或 `confirm` 为 `true` 被拒绝）。
5. 完成：返回 `{workflow, created, warnings}`；`created` 列出包内 key 与新 ID，重命名通过 warnings 报告。

失败路径：

- zip/manifest/闭包/包结构/分类非法：400 `validation_error`，不写任何资产。
- 图拓扑/绑定非法（映射后）：400，已创建的专家与 Skill 保留，不回滚；调用方按列表清理。
- 创建中途失败：原错误直接返回；此前已创建的资产保留。
- 名称后缀用尽或并发抢占：409 `name_conflict`；同样不回滚。
- 导出时图非法/专家缺失：400；Skill 包缺失/损坏：500 `package_unavailable`。

## 4 不可变引用

- DSL v1：`WorkflowDsl` 的字段与端点语义不变；本场景不修改 `GET /workflows/{id}/dsl`、`POST /workflows/import`。
- 图结构：`WorkflowGraph` 的阶段/节点/边/布局/`viewport` 形状不变；节点可选字段 `resetContextOnReentry` 随图保留且缺省为 `false`；bundle 只在节点上把 `expertId` 换成 `expertKey`。
- Skill 包：根 `SKILL.md`、附件只允许 `scripts/` / `references/`、frontmatter 三键、大小/文件数限制不变；bundle 不定义第二套包规则。
- 专家：名称、颜色、role、duty、persona、有序 `skillIds` 的规则不变；bundle 只复用 `create`。
- `skill_category`：只读参考数据，不自动创建分类。

## 5 测试方案

| 角色 | ID | 覆盖 |
|---|---|---|
| R1 | `TC-WFB-001` | 导出 zip：manifest 与 Skill 原包、图用 `expertKey`、闭包去重、节点 `resetContextOnReentry` 保留 |
| R2 | `TC-WFB-002` | 导入空环境：图/ID/布局与节点 `resetContextOnReentry` 不变，专家绑定与 Skill 顺序正确，版本保留 |
| R3 | `TC-WFB-003` | 重复导入：名称/slug 加后缀，已有资产不变，最终名称/slug 正确 |
| N1 | `TC-WFB-004` | 非法 manifest 与错误 Content-Type：400/415，非法包零写入 |

补充：组件层另有导出闭包、导入往返、旧包缺字段按 `false` 导入与重复导入用例；架构依赖测试覆盖 `CMP-bundle` 只依赖 `workflow`/`expert`/`skill`/`kernel`。

## 6 状态与欠账

`verified`（2026-12-08）：入口、运行序、不可变引用与 3 正 1 反测试齐备；`bun test` 全量通过。实现与验证记录见 [`result.md`](../../../../../works/2026-12-08-workflow-bundle/result.md)。
