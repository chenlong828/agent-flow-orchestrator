---
layer: works
module: bundle
status: closed
updated: 2026-12-08
---

# 评审记录（P1）

结论：**通过**。无 blocker；decision 均已落文档与测试；hold 已转待办。

## Blocker

无。

## Decision now

| 决策 | 依据 | 落点 |
|---|---|---|
| 新增 `CMP-bundle` 作为唯一跨域编排组件 | 跨三域写只在 L2；避免 workflow/catalog/gateway 越界 | [`proposal.md`](proposal.md) §3.1、[`bundle/spec.md`](../../design/components/bundle/spec.md) |
| Skill zip 改用 `fflate`，读写都换 | 用户确认；消掉手写 zip 与两套实现 | [`result.md`](result.md) §3、`tests/components/skill` 回归 |
| `importPackage` 保留包内版本，slug 冲突时重建包 | 跨环境迁移不能把版本重置为 v1.0 | `TC-WFB-003`、`tests/components/skill/import.test.ts` |
| 导入失败不回滚、不做导入任务表 | 用户确认：小规模文件/数据库读写，不套大数据范式 | `SCN-0104` 失败路径、`TC-WFB-004` |
| 限额 512 MiB / 专家 200 / Skill 500 | 覆盖常见包并给内存缓冲留余量 | `bundle/spec.md` §3.3、`zip.ts` 常量 |

## Verified sound

- 导出闭包去重、顺序、启停、viewport 与原包字节：`TC-WFB-001` + 组件测试。
- 空环境导入重建、图/ID/布局与 Skill 版本保留：`TC-WFB-002`。
- 重复导入后缀与已有资产不变：`TC-WFB-003`。
- 非法 manifest 零写入、错误 Content-Type 415：`TC-WFB-004`。
- Skill 草稿/保存/详情/文档/下载/种子回归：32 pass。
- 架构依赖：`bundle` 只允许 `workflow`/`expert`/`skill`/`kernel`，无 store/Db/FileStore 导入。

## Hold

| 项 | 原因 | 去向 |
|---|---|---|
| 大包流式/后台导入 | 当前整包读入内存，512 MiB 上限兜底 | 后续按实际包规模再立 |
| 单专家/单 Skill 独立导出 | 超出本轮“按工作流整体包”范围 | 后续可复用同一格式 |
| 失败回滚/导入任务表 | 用户明确不做 | 不排期 |
| 工序目录归档到 `history/works/` | 收口文件已完成，待归档动作确认 | 下一步 |
