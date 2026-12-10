---
layer: works
module: run
status: closed
updated: 2026-12-10
---

# P2 评审：运行列表隐藏与分页

> 定级：P2；评审对象为本次 diff。裁决档位定义见 `arch-design-spec` 第 8 步。

## 1 结论

**通过（有条件通过 → 条件已落）**。blocker 0；decision 3 已落契约与 pinning 测试；hold 3 已转待办/边界说明。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 只允许隐藏 `done` 运行；取消隐藏不限状态 | 允许隐藏运行中/等待中的运行会把待人工确认的工作藏起来，违反「观察者能看见需要干预的运行」；自动把活跃运行置为不可见不可接受 | `CMP-run` §4 不变量、`API-61` 错误映射、`TC-RUN-032` |
| `D-02` | 用集合端点 `PATCH /runs` 承载单条与批量，不新增 `POST /runs/{id}/hide` | 单条专用端点会让 UI 为批量操作发 N 个请求，且隐藏/取消隐藏需要两套路径；集合端点一次原子校验与写入，单条传 1 个 ID 即可 | `CMP-http-gateway` §4.1.1、`RunVisibilityPatch`、`TC-RUN-029`/`030` |
| `D-03` | `hidden` 查询用 `true/false/all` 三态，缺省 `false` | 用两个布尔参数（`hidden` + `includeHidden`）会产生矛盾组合；`all` 明确表达「两者都看」。缺省 `false` 与「默认不显示隐藏」目标一致，且未隐藏任何记录时行为不变 | `CMP-http-gateway` §4.1.1、`CMP-run` `RunQuery`、`TC-RUN-029`/`031` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 默认列表兼容 | 未隐藏任何记录时 `GET /runs` 返回全部；`TC-RUN-029` 首次断言 3 条全部 `hidden=false` | 通过 |
| 隐藏不碰运行语义 | `setVisibility` 只更新 `hidden`/`updated_at`，不写 `state`/`outcome`/`current_node_id`/`archive_state`/`finished_at`；`TC-RUN-025` 断言详情仍为 `done` 且可访问 | 通过 |
| 批量原子 | 事务内先 `select ... for update` 全部目标，再校验缺失/状态，最后统一更新；`TC-RUN-028` 断言含未结束运行时已结束项也未被部分隐藏 | 通过 |
| 幂等 | `update ... where hidden <> $2 returning id`，重复设置 `updated=0`；`TC-RUN-030` | 通过 |
| 多状态 + 分页 | `state = any($n::text[])`，`count(*)` 与列表共用 where；`TC-RUN-031` 覆盖并集、两页、越界 offset 与隐藏叠加 | 通过 |
| 迁移可回滚 | 只加列与索引，默认 `false`；旧版本忽略新列；删除列另写迁移，不自动执行 | 通过（设计约束） |
| OpenAPI 与实现一致 | 50 path / 68 operation / `x-api-count=67`；`RunVisibilityPatch` 字段白名单测试通过 | 通过 |
| 迁移测试 | `tests/db/schema.test.ts` 断言 2 个迁移、`hidden` 非空默认 false、隐藏索引存在；`tests/components/platform/db.test.ts` 断言重复执行跳过两个迁移 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | 按用户隔离隐藏 | 当前无登录/账号，`hidden` 是单租户全局字段；加用户维度会改鉴权与表结构，超出本需求 | 后续需要账号体系时另立需求 |
| `H-02` | 自动隐藏规则（按名称/工作区/时间） | 用户明确要「手动标记 + 批量隐藏」；自动规则会误伤真实运行 | 不做；如未来需要，另立需求并先定识别口径 |
| `H-03` | UI 的分页器、翻页后 Tab 计数、页码 URL 恢复 | UI 是独立项目，且 `agent-flow-ui` 的 `OQ-9` 未裁定、roadmap 明确「裁定前不新增分页代码」；后端契约已具备，不能作为本轮 UI 验收项 | [`ui-handoff.md`](ui-handoff.md) 标注为 `OQ-9` 裁定后的候选方案；UI 可见性已由 `REQ-0036` 接入 |

## 6 评审清单

- [x] 契约 diff 已写：`RunSummary.hidden`、`RunQuery.states/hidden`、`RunVisibilityPatch/Result`、`API-61`。
- [x] 迁移与回滚说明已写：`0002_run_hidden.sql` 只加列与索引；应用先回退，字段保留。
- [x] 测试计划已执行：4 条场景测试 + schema + OpenAPI + 字段白名单 + 全量回归。
- [x] 默认行为变化已写明：隐藏过记录后，不传 `hidden` 的调用方看不到隐藏项；这是本需求目标。
- [x] 无新增组件、无分层依赖变化、无新第三方依赖。
