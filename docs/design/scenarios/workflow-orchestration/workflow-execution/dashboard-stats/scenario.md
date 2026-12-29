---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-29
flow: FLOW-RUN-012
scenario: SCN-0320
domain: 工作流编排
valueStream: 工作流运行
title: Dashboard 统计聚合（只读）
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-http-gateway
    path: src/components/http-gateway/routes/stats.ts
    symbol: handleStats
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-run-orchestrator
    path: src/components/run/stats-queries.ts
    symbol: createStatsQueries
  - component: CMP-run-orchestrator
    path: src/components/run/stats.ts
    symbol: aggregateDashboardStats
  - component: CMP-run-orchestrator
    path: src/components/run/stats-read.ts
    symbol: readStatsRuns
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.14 Dashboard 统计聚合（只读）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.4 Dashboard 统计端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.12 Dashboard 统计 DTO
tests:
  - role: R1
    id: TC-STA-001
  - role: R2
    id: TC-STA-006
  - role: R3
    id: TC-STA-008
  - role: N1
    id: TC-STA-030
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: getDashboardStats
    kind: openapi-operation
---

# Dashboard 统计聚合（只读）

## 1 场景与价值

用户进入 Dashboard 页面后，需要一个只读聚合接口一次返回窗口内执行情况、执行时间、token 用量与系统资产/调度当前快照，而不是前端拉取分页列表自行拼凑或被分页上限误导。`GET /api/v1/stats/dashboard`（`API-90`）以 `af-orchestrator` 的 PostgreSQL 当前数据为唯一权威：运行/节点/任务状态与结果分布、复用 `REQ-0105` `computeRunTiming` 口径的四类运行耗时与节点/任务实际执行耗时、按 `(task_id, attempt)` 持久化后的 token 累计与覆盖率，以及全库资产/调度快照。

结果：窗口/筛选/分桶、固定枚举顺序、`null` 语义、Top 10 稳定排序与错误封套一次冻结；隐藏/已归档运行与已删除资产的冻结名称仍可统计；同一请求统一 `now`；只读且固定批量查询无 N+1；不影响既有运行列表/详情、执行面与调度语义。

## 2 入口

- HTTP：`GET /api/v1/stats/dashboard`（`API-90`）；`range` 缺省 `7d`，可选工作流/Harness 冻结 ref 过滤。
- 网关路由：`src/components/http-gateway/routes/stats.ts#handleStats`（参数校验与非 GET 404），在 `app.ts#createHttpApp` 分发。
- 领域聚合：`src/components/run/service.ts#createRunService` 暴露 `getDashboardStats`；`stats-queries.ts#createStatsQueries` 统一取 `now` 并批量读取；`stats.ts#aggregateDashboardStats` 为纯函数聚合；`stats-read.ts#readStatsRuns` 等为参数化只读 SQL。
- OpenAPI：`src/components/http-gateway/openapi.yaml#getDashboardStats`（`API-90`、`DashboardStats` 等 schema、版本 `0.6.11`、`x-api-count=96`）。

## 3 运行序

流程定义：`FLOW-RUN-012`。

1. 入口校验：非 GET 一律 `404 not_found`；`range` 缺省 `7d`、重复取最后值、只允许 `24h/7d/30d/all`，非法/空串 `400 validation_error` 且 `details.field="range"`；`workflowId`/`harnessId` 缺省或空串不筛选、重复取最后值、非空必须合法 UUID，否则 `400 validation_error` 且 `details.field` 为对应字段。
2. 窗口与运行集合：同一请求只取一次 `clock.now()` 作为 `to`/`generatedAt`。`24h`/`7d`/`30d` 为 `[now-delta, now]` 闭区间；`all` 仅 `created_at <= now`，`window.from` 为选中运行最早 `created_at`（无运行 `null`）。运行集合按 `workflow_ref_id`/`harness_ref_id` 冻结字段过滤并包含 `hidden=true` 与已归档运行；合法 UUID 无数据返回 `200` 空聚合，`assets`/`schedule` 仍为全库当前快照。
3. 批量读取：按运行集合读取 `run_node`、归属 `task`（`task.run_id ∈ runIds ∪ run_node.task_id` 锚点）、`task_attempt`、`task_usage`，以及全库 `collectedSince`、`assets`、`schedule` 快照；有运行固定 8 条只读查询、无运行 4 条，与数据量无关，无逐条详情 N+1，不写任何表。
4. 状态与分布：`overview.runs` 与 `execution.runsByState`（6 项固定顺序）/`runsByOutcome`（3 项）/`nodeStates`（7 项）/`taskOutcomes`（4 项）按闭集计数含 0；`successRate = succeeded / done` 四舍五入 4 位，`done=0` 为 `null`；`task.outcome=null` 不计入结果分布。分组成功率分母为分组内 `state='done'` 运行数，0 为 `null`。
5. 耗时：对每个运行调用 `computeRunTiming`（同一 `now`），聚合只取非 `null` 样本；`DurationStats` 平均四舍五入整数毫秒、`p50`/`p90` 为 nearest-rank（升序第 `ceil(p*samples)` 个），`samples=0` 时三值为 `null`。`nodeDurationMs`/`taskDurationMs` 取 `dispatched_at` 与 `finished_at` 均非空者 `max(0, finished_at - dispatched_at)`，缺端点排除、倒挂下限 0。
6. token 与覆盖率：读取归属任务全部 `task_usage` 行（多 attempt 累加）求和五个分量；缺 `total` 使用分量和；`tasksSettled` 为归属 `task` 中 `state='done'` 且 `outcome` 非空的任务数，`tasksWithUsage` 为其中存在有效用量行的任务数，`ratio` 四位小数、分母 0 为 `null`；`collectedSince` 为全库最早有效 token 任务完成时间（不受窗口/筛选影响）。按任务所属节点归属专家，无节点归属用量不强行分配（总量与专家合计差额体现）。
7. 趋势与排行：`24h` 用 UTC 小时桶、其余用 UTC 自然日桶，按所属运行 `created_at` 归属；非 `all` 窗口即使无数据也零值补全覆盖窗口（`floor(from)` 到 `floor(to)` 含边界半桶），`all` 无运行时趋势为 `[]`。工作流/Harness 按冻结 `(ref_id, name)`、专家按冻结 `expert_name`（组内保留非空 `expert_id`，终态清空后同专家运行合并）分组；每组最多 10 项，按主计数（`runs`/`nodeExecutions`）降序、名称升序、ID 升序稳定排序，同一分组在 `execution`/`timing`/`tokens` 保持同一顺序；无数据返回 `[]`。
8. 资产与调度：`assets` 统计工作流/专家/Skill/Harness（含健康闭集）/工具（`status='available'`）/触发器/预定义任务/工作区；`schedule` 统计当前活动运行状态、待确认运行数、排队/运行中任务数；均为全库当前快照，不受窗口/筛选影响。

失败路径：

- 参数非法统一 `400 validation_error`（`details.field` 指明字段），不新增错误码；非 GET 走 `404 not_found`；数据库/服务异常沿用既有 `500 internal` / `503 service_unavailable`。
- 空库/无匹配运行返回 `200` 空聚合：分布数组为固定枚举含 0、分组/排行数组为 `[]`、`successRate`/`ratio`/耗时分位等无样本为 `null`，不出现 0 冒充无数据。
- 只读：查询失败不产生部分写入；不修改运行/任务/token 数据，不改变既有 `API-42`–`API-62` 与执行面语义。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`getDashboardStats(query)` 方法与 `DashboardStats` 返回类型。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.14 Dashboard 统计聚合（只读）：窗口/分桶、状态与结果、耗时、分组与 Top 10、token 覆盖与 `collectedSince`、资产/调度快照、查询次数与实现口径。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.4 Dashboard 统计端点：`API-90` 路径、参数校验、错误与空聚合语义。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.12 Dashboard 统计 DTO：响应分组、`DurationStats`、固定枚举、Top 10、OpenAPI schema 与计数。
- 根契约 [`dashboard-stats-v1`](../../../../../../../../docs/design/contracts/dashboard-stats-v1.md) §3–§4 与根需求 [`REQ-0104`](../../../../../../../../docs/requirements/REQ-0104-dashboard-stats.md)。
- OpenAPI `src/components/http-gateway/openapi.yaml#getDashboardStats` 与 `DashboardStats`/`Stats*` schema。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-STA-001` | 空库默认 `7d`：窗口与统一 `now`、全部固定枚举数组/空分组、趋势零值补齐（`24h` 25 小时桶、`7d` 8 日桶）、`all` 无运行为 `[]`、空聚合与 `null` 语义、资产/调度零快照 |
| R2 | `TC-STA-006` | 四类运行耗时复用 `computeRunTiming`（进行中按统一 `now`、确认节点人工等待、无执行证据计 0），`overview.timing`/`nodeDurationMs`/`taskDurationMs` 均值与 nearest-rank p50/p90、趋势与按工作流/专家分组一致 |
| R3 | `TC-STA-008` | token 多 attempt 累加、部分字段与缺 `total` 补齐、覆盖率 `tasksWithUsage/tasksSettled/ratio`、全库 `collectedSince`、UTC 日桶趋势、按工作流/Harness/专家排行与覆盖、无节点归属用量不计入专家合计 |
| N1 | `TC-STA-030` | 非法/空 `range`、非法 UUID、重复参数取最后值、空串不筛选、未知参数忽略、非 GET 与未知子路径 404 `not_found`、合法 UUID 无匹配数据 200 空聚合且 `assets`/`schedule` 仍为全库快照 |

补充用例（同测试文件，均通过）：`TC-STA-002`（状态/结果固定枚举顺序、成功率四位小数与分母 0 `null`、无 done/无 settled 时 `null`）、`TC-STA-003`（24h/7d/30d/all 窗口闭区间边界与 UTC 小时/日桶）、`TC-STA-004`（筛选 AND、隐藏与归档纳入、冻结工作流/Harness 名称不取当前名）、`TC-STA-005`（专家冻结名与 `expertId=null` 合并聚合、`confirm` 不计入专家）、`TC-STA-007`（节点/任务耗时缺端点排除、倒挂 clamp 0、nearest-rank）、`TC-STA-009`（资产与调度全库快照不受窗口/筛选/隐藏影响）、`TC-STA-010`（12 组 Top 10 按主计数降序、名称升序、ID 升序且各区块顺序一致）、`TC-STA-011`（只读无写、1 与 5 个运行查询数同为 8 条且数据行数不变）、`TC-STA-012`（既有 `/healthz`、`/api/v1/runs`、`/api/v1/workflows` 与未知路由回归）、`TC-STA-020`（`DurationStats` 纯函数 nearest-rank/均值/空样本）、`TC-STA-040`（OpenAPI `API-90` 路径/参数/schema 与计数版本断言）。

测试落点：`tests/components/http-gateway/dashboard-stats.test.ts`（`TC-STA-001`～`030`，13 条）、`tests/components/run/dashboard-stats.test.ts`（`TC-STA-020`，1 条）与 `tests/components/http-gateway/openapi.test.ts`（`TC-STA-040` 及计数/`$ref` 断言）。2026-12-29 T4 实跑：两文件 `14 pass / 0 fail / 307 expect`，OpenAPI 两文件 `37 pass / 0 fail / 1602 expect`。

## 6 覆盖边界

- 不覆盖 `af-ui` Dashboard 页面渲染、筛选/刷新/加载/失败重试/空态/覆盖率展示（由 `af-ui` `SCN-0038` 与 `CMP-dashboard` 覆盖）；不覆盖 `af-client` DSH token 采集（T2）与 scheduler 结果接受写入 `task_usage`（T3）。
- 不覆盖历史 token 回溯、子代理内部 token 统计或存量数据回填（`REQ-0104-OQ1`/`OQ2`）；历史运行如实计入未覆盖样本并返回 `collectedSince`。
- 不覆盖按完成/执行时间筛选、自动轮询、分页/导出/下钻端点、写统计端点或缓存；不新增迁移、依赖、外部服务或主版本变化。
- 不覆盖 `executor-http-v3` 双副本 D5 全量对账收敛（`REQ-0104-OQ3`，仅按契约最小同步 `usage` 说明）。
