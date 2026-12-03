---
layer: works
module: global
status: active
updated: 2026-12-03
procedure: 2026-12-03-db-baseline-squash
level: P1
---

# 工序：数据库迁移折叠为单基线（0.6.7）

## 1 背景

当前 `db/migrations/` 有 `0001_baseline.sql` 与 `0002`–`0016` 共 16 个迁移。2026-12-03 用户确认：现在只有 dev（`agentflow`）与 local（`agentflow_local`）两份库，要求把数据库迁移全部折叠、刷新一个新版本。

目标不是改变最终 schema，而是把「增量历史」折叠成一份干净的当前基线，减少后续启动/测试的迁移步骤与 checksum 链，并让 dev/local 两个库以同一份基线重建。

## 2 范围

| 做 | 不做 |
|---|---|
| 用当前最终 schema 生成一份干净的 `0001_baseline.sql` | 不改变任何业务表结构、约束、索引与数据语义 |
| 删除 `0002`–`0016`，迁移列表只剩 `0001_baseline.sql` | 不保留旧迁移文件作为 no-op |
| 更新迁移列表、表数量、checksum 相关测试与文档 | 不改业务代码、HTTP 契约、调度器与 UI |
| 版本升到 `0.6.7`（`package.json` + OpenAPI `info.version`） | 不做新功能、不做依赖升级 |
| 备份后重置 `agentflow` 与 `agentflow_local`，重跑 seed | 不迁回旧的 run/资产/任务数据（只保留备份库） |
| 发 `v0.6.7` 并部署 local（3100）；重启 dev（3101） | 不动 UI/client 仓库与它们的 release |

## 3 关键决策（已确认）

| 问题 | 结论 |
|---|---|
| 折叠粒度 | 单个 `0001_baseline.sql`，包含全部 23 张业务表与 `skill_category` 6 条参考数据 |
| 数据 | 先做 PostgreSQL 模板备份；两个库清空重建并重跑 seed；不迁回旧业务数据 |
| 版本 | `0.6.7`，作为新基线后的首个 release |
| local 部署 | 推 `v0.6.7` tag，`af deploy 0.6.7`；部署前迁移与部署后健康都验证 |
| 旧迁移文件 | 删除；历史留在 git 与 `0.6.6` release 中 |

## 4 验收

1. `db/migrations/` 只有 `0001_baseline.sql`；新库迁移后与折叠前 `agentflow` 的表、列、默认值、约束、索引完全一致。
2. `tests/db/schema.test.ts`、`tests/components/platform/db.test.ts` 的迁移列表为单条；`bun run check` 全绿；`quality:report` 违规 0。
3. `agentflow` 与 `agentflow_local` 均为 1 条迁移、23 张业务表、`skill_category` 6 条，seed 可执行。
4. 备份库存在且可查询（`agentflow_bak_*`、`agentflow_local_bak_*`）。
5. `v0.6.7` 已发布并部署到 3100；3101 已重启；两者 `/healthz` 正常且 `/openapi.yaml` 版本为 0.6.7。
6. 工序记录补齐 brief / result / review；commit 绑定本工序。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-SQSH-01` | change | db | 从当前 schema 生成并校验新 `0001_baseline.sql` | 待开始 |
| `T-SQSH-02` | change | db | 删除 `0002`–`0016`，只保留单基线 | 待开始 |
| `T-SQSH-03` | change | test | 迁移列表/表数量测试改为单迁移 | 待开始 |
| `T-SQSH-04` | docs | design | README、platform/skill 规格中的迁移计数与迁移引用同步 | 待开始 |
| `T-SQSH-05` | release | global | 版本 0.6.7、tag、push | 待开始 |
| `T-SQSH-06` | ops | db | 备份 + 重建 `agentflow` / `agentflow_local` + seed | 待开始 |
| `T-SQSH-07` | ops | global | `af deploy 0.6.7`、重启 3101、健康校验 | 待开始 |
| `T-SQSH-08` | docs | works | result / review 与 roadmap 收口 | 待开始 |

## 6 装载清单

`db/migrations/*`、`tests/db/schema.test.ts`、`tests/components/platform/db.test.ts`、`README.md`、`docs/design/components/platform/spec.md`、`docs/design/components/skill/spec.md`、`package.json`、`src/components/http-gateway/openapi.yaml`、`docs/plan/roadmap.md`、本目录。

## 7 关联

- 用户裁决：2026-12-03「把数据库全部折叠，刷新一个新的版本」。
- 前置：`630fe76` 专家工具与参考知识下线（最后一个增量迁移 `0016`）。
- 环境：dev `agentflow`（3101）、local `agentflow_local`（3100，`~/productive/agent-flow` 的 `af` 管理）。
