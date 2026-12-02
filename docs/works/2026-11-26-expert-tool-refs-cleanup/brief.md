---
layer: works
module: expert
status: active
updated: 2026-11-26
procedure: 2026-11-26-expert-tool-refs-cleanup
level: P2
---

# 工序：专家工具与参考知识字段整体下线

## 1 背景

2026-11-22 的 [`2026-11-22-expert-structure`](../2026-11-22-expert-structure/brief.md) 已把专家收敛为「角色定位 + 职责范围 Markdown + 性格 + Skill 组合」，工具清单、参考知识、技能配合顺序、验证顺序、任务解读进入过渡期：读恒空、写忽略。UI 侧已于 2026-11-22 完成 `c55522b feat(experts): 详情收敛为两区`，专家页面只读写 `name/color/role/persona/duty/skillIds`，不再访问 `tools/refs/toolIds/skillOrder/verifyOrder/notes/toolCount`。

本工序删除过渡期的数据库对象与 API 字段，完成整体下线。

## 2 范围

| 做 | 不做 |
|---|---|
| 迁移 0016：删 `expert_tool`、`expert_ref` 表与 `expert.skill_order`/`verify_order`/`notes` 列 | 不改 UI 仓库；UI 的 `tools/import-experts.mjs`、`tools/demo-seed.mjs` 仍会提交旧字段，需 UI 侧另行调整 |
| expert 领域去掉 `setTools`、`listExpertsUsingTool`、`toolCount`、`toolIds`、`refs`、`skillOrder`、`verifyOrder`、`notes` | 不删除工具组件本身；工具表、工具引用页与 `usedByCount` 字段保留（恒为 0） |
| HTTP 去掉 `/experts/{id}/tools` 端点与相关请求字段；旧字段作为未知字段返回 400 | 不改工作流、运行编排与 Skill 装配 |
| catalog 去掉工具摘要、参考知识投影与相关计数 | 不引入替代的专家工具能力 |
| 规格、场景、OpenAPI、测试同步 | 不改历史归档件 |

## 3 关键决策（已确认）

| 问题 | 结论 |
|---|---|
| 清理范围 | 完整下线：删库对象 + 删 API 字段/端点，不做只删库的兼容方案 |
| 工具 `usedByCount` | 保留字段但恒为 0，避免 UI 工具页跟着改契约 |
| 工具引用页 | 保留端点，恒返回空；删除工具不再被专家引用阻塞 |

## 4 验收

1. 数据库不再有 `expert_tool`、`expert_ref` 表与 `expert` 的三列；迁移可一次性执行。
2. `ExpertService` / `ExpertRead` / `ExpertDetailView` 不再暴露工具与参考知识字段；`POST/PATCH /experts` 携带旧字段返回 400。
3. `PUT /experts/{id}/tools` 返回 404；`PUT /experts/{id}/skills` 与 `PATCH /experts/{id}` 行为不变。
4. 工具 `usedByCount` 恒为 0；工具引用页恒为空；Skill 引用页仍返回引用专家。
5. `bun run typecheck`、`bun test --max-concurrency=1` 通过；迁移、seed 与本地服务验证通过。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-EXP-CLN-01` | change | db | 迁移 0016 删除两表三列 | 完成 |
| `T-EXP-CLN-02` | change | expert | 领域类型/读写/store 去掉工具、引用与弃用字段 | 完成 |
| `T-EXP-CLN-03` | change | catalog | 去掉工具摘要、参考知识投影、toolCount 与 listExpertsUsingTool | 完成 |
| `T-EXP-CLN-04` | change | http-gateway | 字段白名单、路由、dto 与 OpenAPI 清理 | 完成 |
| `T-EXP-CLN-05` | test | 全部 | 契约测试与快照同步 | 完成 |
| `T-EXP-CLN-06` | docs | design | expert/catalog/http-gateway/tool/architecture/场景同步 | 完成 |
| `T-EXP-CLN-07` | ops | local | 本地迁移、seed、开发实例验证 | 完成 |
