---
layer: works
module: global
status: closed
updated: 2026-12-03
procedure: 2026-12-03-db-baseline-squash
level: P1
---

# 交付前自审：数据库迁移折叠为单基线

> 说明：本文件是交付前自审，不是独立评审上下文；结论按 `arch-design-spec` 第 8 步四档。

## 1 结论

**通过**：无 blocker；4 条 decision now 已落文档、测试与发布记录；4 条 hold 已记录。

## 2 Blocker

无。折叠前已用 `agentflow_bak_20261203084755` 与 `agentflow_local_bak_20261203084755` 做模板备份；折叠后两库与原库 schema 逐项对比一致。

## 3 Decision now

| # | 决定 | 落点 | 证据 |
|---|---|---|---|
| `D-01` | 单基线替代 `0001`–`0016`，不保留 no-op 增量 | `db/migrations/0001_baseline.sql`；删除 0002–0016 | 提交 `6562503`；迁移列表测试为单条；`schema_migrations` 仅 1 行 |
| `D-02` | 两个库先备份、再清空重建并 seed，不迁回旧数据 | `agentflow_bak_20261203084755`、`agentflow_local_bak_20261203084755`；新库 seed | 备份存在；新库 21 表 / 1 迁移 / 6 分类 / 17 专家 |
| `D-03` | 版本升 0.6.7；local 用 `orchaster=v0.6.7 client=v0.6.5 ui=v0.6.5` 发布 | tag `v0.6.7`；`releases/0.6.7/manifest.json` | `af deploy` 输出与 manifest |
| `D-04` | 不保留旧迁移文件；历史只留在 git 与 0.6.6 release | `git log`、`releases/0.6.6` | `db/migrations/` 只有 0001 |

## 4 Verified sound

| # | 查了什么 / 怎么查 | 结果 |
|---|---|---|
| `V-01` | 新基线与旧最终 schema 是否一致 | `diff-schema.ts`：表 21/21、列 197/197、约束 149/149、索引 49/49，两库均一致 |
| `V-02` | 新库迁移是否能被 migrator 正常执行 | `db:migrate` 两库均 `applied=1 skipped=0`；测试库全量迁移通过 |
| `V-03` | 测试是否仍覆盖完整 schema | `bun run check` 458 pass / 1 skip；`schema.test.ts` 21 张表、1 迁移、分类 6 条通过 |
| `V-04` | 发布后 3100/3101 是否为新版本 | 两端 `/healthz` 200，`/openapi.yaml` 均为 `version=0.6.7` |
| `V-05` | UI/client 是否被误升级 | 发布 manifest 仍为 `client=v0.6.5 ui=v0.6.5`，与 0.6.6 一致 |
| `V-06` | 质量门禁 | `quality:report` 违规 0 条；`docs:check` 18 个场景通过 |
| `V-07` | 参考数据 | 两库 `skill_category` 均为 6 条；seed 均成功 |

## 5 Hold

| # | 项 | 为什么不阻塞 | 去向 |
|---|---|---|---|
| `H-01` | 旧 release 0.6.6 不能直接回滚到当前库 | 当前库是新基线 checksum；回滚需要恢复旧备份库并使用 0.6.6 | 记录在 result §6；如真要回滚按此执行 |
| `H-02` | 历史工序里的旧迁移链接失效 | 历史记录不参与现行设计；link 只影响阅读 | 保留，必要时另立文档工序修复 |
| `H-03` | 大量 `agentflow_test_*` 库未清理 | 不影响运行与测试；每次测试按 pid 新建 | `af db:clean-test` 可清理，本次未做 |
| `H-04` | `agentflow_ui_eval` 未折叠 | 不属于 dev/local 两份运行库 | 超出本次范围 |

## 6 反对意见与残余风险

- 反对「清空两库」的意见成立：会丢掉历史 run、任务与资产数据。已用模板备份保留旧库；如果后续需要恢复某条 run，只能从备份库查询，不能直接迁回新库。
- 生成基线依赖 PostgreSQL 18 的 catalog；换 PostgreSQL 大版本时需要重新验证生成的 DDL（本次环境为 18.4）。
- `NOT NULL` 约束名在旧库与新库不同，但代码不引用这些名称；如果未来有按名称匹配的运维脚本，需改为按表/列判断。

## 7 验证命令

```text
bun docs/works/2026-12-03-db-baseline-squash/diff-schema.ts agentflow_bak_20261203084755 agentflow
bun docs/works/2026-12-03-db-baseline-squash/diff-schema.ts agentflow_local_bak_20261203084755 agentflow_local
bun run check
bun run quality:report
af db:status
af health
```
