---
layer: works
module: global
status: frozen
updated: 2026-12-11
procedure: 2026-12-11-oq-cleanup
level: P1
---

# 结果：开放问题清理与执行面契约对齐

## 1 结论

`plan/open-questions.md` 中 26 条未关闭条目已全部逐条核对并关闭：9 条已解决/失效、10 条用户裁决不再跟踪、7 条定方案。其中：

- OQ-12/14/15/16 已按用户裁决修订执行面契约 v3（C-05 终止范围、`timeout` 超时码、摘要不重试、`downloadUrl` 只作描述）；
- OQ-7 已落地 catalog/skill/expert 列表读模型批量化，响应不变、不再逐条查询；
- OQ-29 已落地调度器取消超时结算：取消中的任务不重发、不占容量，超过 60s 自行 `done(cancelled)`，但仍参与 digest 门禁。

无 schema、无数据所有权、无模块切分、无新依赖变化。全量 `485 pass / 1 skip`，`typecheck` 通过，`docs:check` 通过，`quality:report` 违规 0、工具健康 8/8。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| 开放问题 | `plan/open-questions.md` 26 条状态/结论/去向；摘要改为「无未关闭条目」 |
| 契约 | `executor-http-v3`：`C-05`、§4.2 #4、§4.3 #2/#6、§5 `downloadUrl` 注释、§11.8 修订记录 |
| 组件规格 | `scheduler` §4.3/§4.6/§6；`skill` 的 `getSummaries`；`expert` 的 `listExpertsUsingSkills`；`catalog` 的批量依赖与验证 |
| 场景 | `SCN-0203` 摘要不重试与 `downloadUrl` 说明；`SCN-0204` 取消结算与 `TC-EXC-005`；`SCN-0202` 超时码 |
| `CMP-skill` | `SkillRead.getSummaries`；`skill_tag` 按页批量；`listSkills`/`getSkill`/`getSummary` 复用批量标签 |
| `CMP-expert` | `ExpertRead.listExpertsUsingSkills`；`personaForExperts` / `skillIdsForExperts` / `listUsingSkills`；`ExpertRead.list` 批量 persona/skillIds |
| `CMP-catalog` | Skills 列表一次批量 `usedByCount`；Experts 列表/详情一次 `getSummaries`（预览仍只取前 3） |
| `CMP-scheduler` | `CANCEL_SETTLE_MS=60000`；reconcile 先判取消；dispatch 过滤取消中任务的重发/容量，但保留 digest 门禁 |
| 测试 | skill/expert/catalog 批量契约测试；scheduler `TC-EXC-005`；既有断言未改 |
| 文档 | 工序 `brief.md`/`design.md`/`review.md`；决策记录 [`2026-12-11-oq-cleanup-decisions.md`](../../../history/decisions/2026-12-11-oq-cleanup-decisions.md) |

## 3 验收对照

| 验收项 | 结果 |
|---|---|
| 26 条 OQ 有结论与去向，摘要不再声称还有 hold/待定 | 通过，见 [`open-questions.md`](../../../plan/open-questions.md) |
| roadmap 过期计数修正、工序登记 | 通过 |
| 契约 C-05/超时码/摘要重试/`downloadUrl` 与实现一致 | 通过，§11.8 |
| scheduler 规格记录取消超时结算 | 通过，§4.3/§4.6 |
| catalog 列表输出不变、批量读取 | 通过，69 条相关测试 + 全量回归 |
| 取消阈值前不结算/不重发、阈值后结算 | 通过，`TC-EXC-005` |
| typecheck / 全量测试 / docs:check / quality | 通过：485 pass / 1 skip；违规 0 |

## 4 决策与后续

- 决策记录：[`2026-12-11-oq-cleanup-decisions.md`](../../../history/decisions/2026-12-11-oq-cleanup-decisions.md)。
- 后续（不阻塞）：client 仓库同步 `executor-http-v3` 契约副本；fan-out 行为在二期项目启动时决定。
- 明确不做：归档浏览、confirm 等待期快照、结构化日志、失败原地重试、日志保留期/配额（均按用户裁决关闭，见 OQ 表）。

## 5 结论落点

| 结论 | 落点 |
|---|---|
| 契约四项澄清 | `docs/design/contracts/executor-http-v3.md` §11.8 与对应正文 |
| 取消结算语义 | `docs/design/components/scheduler/spec.md` §4.3/§4.6；`src/core/kernel/executor.ts` |
| 列表批量化 | `docs/design/components/{skill,expert,catalog}/spec.md`；`src/components/{skill,expert,catalog}` |
| 决策与确认 | `docs/history/decisions/2026-12-11-oq-cleanup-decisions.md`；本工序 `design.md` §9 |
| 开放问题收口 | `docs/plan/open-questions.md` |
