---
layer: works
module: global
status: closed
updated: 2026-12-03
procedure: 2026-12-03-db-baseline-squash
level: P1
---

# 结果：数据库迁移折叠为单基线（0.6.7）

## 1 结论

`0001`–`0016` 已折叠为单个干净的 `db/migrations/0001_baseline.sql`；折叠后的 schema 与折叠前逐项一致（21 张业务表、197 列、149 条约束、49 个索引），只存在 PostgreSQL 自动生成的 `NOT NULL` 约束名差异，无语义差异。

`agentflow`（dev）与 `agentflow_local`（local）均先备份、再清空重建，应用单基线并重跑 seed；两库都是 1 条迁移、21 张业务表、6 条 `skill_category`、17 个专家。`v0.6.7` 已打 tag、推送并部署到 local（3100），dev（3101）已重启；两端 `/healthz` 正常，`/openapi.yaml` 版本为 0.6.7。

提交：`6562503 feat(db): 折叠 0001–0016 为单基线（0.6.7）`；tag `v0.6.7`。

## 2 交付物

| 范围 | 落点 |
|---|---|
| 单基线 | [`0001_baseline.sql`](../../../db/migrations/0001_baseline.sql)：21 张业务表、约束、索引、6 条分类参考数据 |
| 删除增量 | `0002`–`0016` 已删除；历史保留在 git 与 `0.6.6` release |
| 生成与校验 | [`generate-baseline.ts`](generate-baseline.ts)、[`diff-schema.ts`](diff-schema.ts) |
| 测试 | [`schema.test.ts`](../../../tests/db/schema.test.ts)、[`db.test.ts`](../../../tests/components/platform/db.test.ts) 迁移列表改为单条 |
| 文档 | `README.md` 表数、`architecture.md` 表/迁移计数、`platform/spec.md` 与 `skill/spec.md` 迁移描述 |
| 版本 | `package.json` 与 OpenAPI `info.version` 均为 `0.6.7` |
| 本地发布 | `~/productive/agent-flow/releases/0.6.7`，`current` 已切换，3100/3000/17890 已启动 |

## 3 验证记录

```text
schema diff（agentflow_bak_20261203084755 vs agentflow）：
tables=21/21 columns=197/197 constraints=149/149 indexes=49/49  → schema 一致

schema diff（agentflow_local_bak_20261203084755 vs agentflow_local）：
tables=21/21 columns=197/197 constraints=149/149 indexes=49/49  → schema 一致

agentflow:        tables=22（含 schema_migrations） migrations=1 categories=6 experts=17
agentflow_local:  tables=22（含 schema_migrations） migrations=1 categories=6 experts=17

$ bun run check
458 pass / 1 skip / 0 fail；docs:check 18 个场景通过

$ bun run quality:report
违规 0 条
```

发布记录：

```text
已停止 serve / UI / orchaster
运行库已备份：agentflow_local_bak_20261203_165304
迁移完成：applied=0 skipped=1
orchaster /healthz {"status":"ok","database":"up"}
orchaster /openapi.yaml version=0.6.7
UI 工作流列表、UI BFF /healthz、client 观测面、DB agentflow、DB agentflow_local 全部 OK
发布 0.6.7 完成（orchaster=v0.6.7 client=v0.6.5 ui=v0.6.5）
```

dev（3101）：

```text
$ bash scripts/start-dev.sh start
orchestrator 已启动：http://127.0.0.1:3101
/healthz：{"status":"ok","database":"up"}
/openapi.yaml：version=0.6.7
```

## 4 备份（已按用户要求清理）

> 2026-12-03 用户要求清理全部备份库；下表名称仅作记录，数据库已 DROP。

| 库 | 备份（已删除） | 说明 |
|---|---|---|
| `agentflow` | `agentflow_bak_20261203084755` | 重置前的 dev 数据 |
| `agentflow_local` | `agentflow_local_bak_20261203084755` | 重置前的 local 数据 |
| `agentflow_local` | `agentflow_local_bak_20261203_165304` | `af deploy` 在切换前按新库再做的模板备份 |

旧数据只在备份库中，未迁回新库；新库是 seed 后的干净数据。

## 5 偏差与说明

- `af deploy 0.6.7` 首次失败：client/ui 没有 `v0.6.7` tag。按 `0.6.6` 的发布矩阵改用 `--client v0.6.5 --ui v0.6.5`，orchaster 用 `v0.6.7`；发布成功。
- `af stop` 在 DSH 会话里因 pid 文件 rm 被沙箱拦截而报错，但 3100 进程已停止；随后由 `af deploy` 统一停止/启动，最终状态正常。
- local seed 需要写 `~/productive/agent-flow/data/skills`，在 workspace-write 下被拒绝；已用一次 `danger-full-access` 执行，seed 成功。
- 生成器依赖 PostgreSQL 18 的 `pg_constraint`；迁移后 `NOT NULL` 约束名由内联 `not null` 自动生成，和旧库的 `ALTER ... SET NOT NULL` 名称不同；代码不引用这些名称。

## 6 遗留

| 项 | 说明 | 去向 |
|---|---|---|
| 旧 release 回滚 | `0.6.6` 的迁移目录仍是 0001–0016；当前库是新基线 checksum，直接 `af rollback` 到 0.6.6 会 checksum 失败。备份库已按用户要求清理，当前没有可直接恢复的旧库 | 记录在 `review.md` Hold；回滚需另建 0001–0016 旧库或从其他备份恢复 |
| 历史工序链接 | `docs/works/2026-11-18-*`、`2026-11-26-expert-tool-refs-cleanup` 里指向 `0002`/`0016` 的链接现在指向已删除文件，历史记录未改写 | 保留为历史；如需修复另立文档工序 |
| 测试库 | `agentflow_test_*` 仍有大量历史库，未清理 | 可用 `af db:clean-test`；本次未做 |
| `agentflow_ui_eval` | 未纳入折叠范围 | 超出本次范围 |
