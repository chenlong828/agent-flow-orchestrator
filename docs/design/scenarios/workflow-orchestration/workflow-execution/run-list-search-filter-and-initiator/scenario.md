---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-29
flow: FLOW-RUN-010
scenario: SCN-0318
domain: 工作流编排
valueStream: 工作流运行
title: 运行列表提示词检索、创建时间段过滤与发起方派生
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-run-orchestrator
    path: src/components/run/queries.ts
    symbol: createQueries
  - component: CMP-run-orchestrator
    path: src/components/run/store-run-read.ts
    symbol: createRunReads
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3 公共契约
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 4.12 列表提示词检索、创建时间段与发起方派生（只读）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
tests:
  - role: R1
    id: TC-RUN-066
  - role: R2
    id: TC-RUN-071
  - role: R3
    id: TC-RUN-076
  - role: N1
    id: TC-RUN-073
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: listRuns
    kind: openapi-operation
---

# 运行列表提示词检索、创建时间段过滤与发起方派生

## 1 场景与价值

运行观察者要在大量历史运行里按提交内容找回任务、按时间窗口定位某次运行，并一眼分辨运行来自人工还是触发器（触发器可关联时还要看到触发器与预定义任务名称）。原有 `API-44` 只有 `workflowId`/`state`/`clientId`/`workspacePath`/`hidden` 过滤，响应不含发起方信息。

结果：`API-44` 通过兼容增量新增可选 `q`、`createdFrom`/`createdTo` 与 `RunSummary` 发起方 6 字段（`RunDetail` 继承）；既有参数、排序、分页、错误码与 `total` 语义不变；列表按当前页批量派生发起方，无逐条详情 N+1、不放大行数；不新增端点/API 编号/DB 迁移或索引。

前置：运行已创建并冻结 `intent_markdown` 与 `created_at`；人工发起写入 `created_by`（`X-Actor` 或配置默认 actor）；定时触发运行写入 `created_by='trigger'` 并回填 `trigger_execution.run_id`；触发器/预定义任务定义与绑定存在或可缺失，用于覆盖名称回退。

## 2 入口

- HTTP 读：`GET /api/v1/runs`（`API-44`）的查询参数 `q`、`createdFrom`、`createdTo` 与响应字段 `initiatorType`、`initiatorActor`、`triggerId`、`triggerName`、`predefinedTaskId`、`predefinedTaskName`。
- HTTP 读：`GET /api/v1/runs/{id}`（`API-43`）的 `RunDetail` 继承同组 6 字段，与列表同源。
- 入口校验：`src/components/http-gateway/routes/run.ts#listRuns` 的 `parseRunSearch`/`parseRunCreatedRange`/`parseRunInstant`；非法统一 `400 validation_error` 且 `details.field` 指向对应参数。
- 领域：`CMP-run-orchestrator.list`/`get`；SQL 过滤在 `store-run-read.ts#listRuns`，发起方按当前页 `runIds` 一次批量查询 `listRunInitiators`；映射在 `store-view.ts#toRunSummary`；`RunSummary`/`RunQuery`、`RunListQuery`/`RunRow` 类型见 `src/components/run/types.ts`、`store-types.ts`。

## 3 运行序

流程定义：`FLOW-RUN-010`。

1. 提示词检索 `q`：`queryValue` 重复传取最后值；`trim()` 后空串视为未提供；按 Unicode 码点计数超过 200 → `400 validation_error`（`details.field="q"`）；SQL 用 `escapeLike` 转义 `\`、`%`、`_` 后参数化 `intent_markdown ilike $n escape '\'`，对 `workflow_run.intent_markdown` 原文做大小写不敏感的**字面子串包含**匹配；不解释 Markdown、不匹配清洗后的 `intentPreview`；列表仍不返回完整 `intentMarkdown`。
2. 运行创建时间段 `createdFrom`/`createdTo`：重复传取最后值；必须是带显式时区（`Z` 或 `±HH:mm`，偏移最大 `±14:00`）的合法 ISO-8601/RFC 3339 日期时间；空串/缺时区/仅日期/无效日期、时刻、时区 → `400 validation_error`（`details.field` 为对应参数）；两侧均合法且按纳秒精度 `createdFrom > createdTo` → `400 validation_error`（`details.field="createdTo"`，message 说明 `createdTo` 不能早于 `createdFrom`）；SQL 按 UTC 闭区间过滤 `workflow_run.created_at`（`>=` / `<=`），单边可独立生效，不按 `finishedAt`/`updatedAt` 过滤。
3. 组合与分页：新过滤与 `workflowId`、可重复 `state`、`clientId`、`workspacePath`、`hidden` 在同一 WHERE 按 AND 组合；`count(*)` 与分页查询共用参数与条件，`total` 为过滤后总数；默认排序 `created_at desc, id desc` 与 `sort=queue` 分支/约束不变；`limit` 默认 50、上限 200、`offset` 不变；空结果返回 `200 {items: [], total: 0, ...}`。
4. 发起方判定与映射：存在 `trigger_execution.run_id = run.id` 关联或 `created_by = 'trigger'` → `initiatorType="trigger"`；否则 `created_by` 非空白字符串 → `"manual"`；否则 `"unknown"`。`initiatorActor` 为原始 `created_by`（可 null，不做归一化）；`triggerId`/`predefinedTaskId` 仅在关联命中时返回；`triggerName`/`predefinedTaskName` 经 `trigger_definition`/`predefined_task` 取当前名称（空串归一 null，定义不存在或绑定被级联删除时为 null，但 `created_by='trigger'` 仍判 `trigger`；重命名后跟随当前名称，非启动快照）。
5. 批量与同源：列表在分页查询后按当前页 `runIds` 一次查询 `trigger_execution`（`distinct on (run_id)`，按 `started_at desc nulls last, id desc` 每 run 取 1 条）并 `left join` 定义表，不放大行数、不影响 `count(*)`/分页、不逐条查询或回调详情；详情 `queries.get` 复用同一批量查询，`RunDetail` 与列表字段一致。查询次数固定，与页大小无关（无 N+1）。
6. 兼容：旧调用方不传新参数行为不变；新增字段为只读派生；旧客户端忽略新字段；不新增 named schema/端点/API 编号（`x-api-count` 保持 95），版本按现有补丁递增。

失败路径：

- `q` 超长（201 码点）、时间格式/日期/时刻/时区非法、空串 `createdFrom=`/`createdTo=`、反向区间均返回既有形状 `400 validation_error`，`details.field` 为 `q`/`createdFrom`/`createdTo`，不执行查询、不调用 500。
- 既有 `state`/`workflowId`/`clientId`/`workspacePath`/`sort`/`hidden`/`limit`/`offset` 非法输入仍按原错误语义返回；`sort=queue` 缺 `clientId`/`workspacePath` 或非法 `state` 仍 400。
- 触发器手动「立即执行」不写 `trigger_execution` 且写入调用方 actor，按 `manual` 展示且不伪造触发器名（已知限制）；`trigger_execution` 多行防御取最近一条，不产生重复行或错误 `total`；历史 `created_by` 为空且无关联返回 `unknown` + `initiatorActor=null`。
- 只读查询不写库、不改运行状态/节点/调度/隐藏行为，不修改 `count(*)`/分页结果。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3 公共契约：`RunSummary`/`RunQuery` 类型与 `list`/`get` 方法契约。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §4.12 列表提示词检索、创建时间段与发起方派生（只读）：入口校验、SQL 转义、判定与批量映射。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-44` 参数/错误/兼容与 `API-43` 同源继承。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §5.9 运行编排 DTO：`RunSummary`/`RunDetail` 字段集合。
- OpenAPI `src/components/http-gateway/openapi.yaml#listRuns` 与 `RunSummary` schema（`required` 含发起方 6 字段，可空字段标 `nullable: true`；`startedAt` 为创建时间别名）。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-066` | `q` 大小写不敏感、子串、原文 Markdown 字面匹配；trim 空视为未提供；重复参数取最后值 |
| R2 | `TC-RUN-071` | `createdFrom`/`createdTo` 按 `created_at` 闭区间过滤，端点命中、单边可用、时区偏移按 UTC 等价 |
| R3 | `TC-RUN-076` | 定时触发运行经 `trigger_execution` 返回触发器/预定义任务 ID 与当前名称；重命名跟随当前名；关联删除/定义缺失后名称 `null` 且类型仍为 `trigger` |
| N1 | `TC-RUN-073` | 非法格式/日期/时刻/时区/空串返回 `400 validation_error` 且 `details.field` 对应参数；反向区间返回 `field="createdTo"` |

补充用例（同文件，均通过）：`TC-RUN-067`（`%`/`_`/`\` 字面转义）、`TC-RUN-068`（200/201 码点边界）、`TC-RUN-069`（与其它过滤 AND、分页/`total`/排序）、`TC-RUN-070`（与 `sort=queue` 组合）、`TC-RUN-072`（按 `created_at` 而非 `finishedAt`/`updatedAt` 过滤）、`TC-RUN-074`（人工 `X-Actor`/默认 actor → `manual`）、`TC-RUN-075`（历史空 `created_by` → `unknown`；`created_by='trigger'` 无关联仍 `trigger`）、`TC-RUN-077`（触发器手动立即执行按 `manual`；多关联行不放大/取最近）、`TC-RUN-078`（列表/详情发起方按页批量映射，查询次数与页大小无关，无 N+1）。

测试落点：`tests/components/http-gateway/run-list-filters.test.ts`（`TC-RUN-066`–`078`）；OpenAPI 结构与字段白名单在 `tests/components/http-gateway/openapi.test.ts`/`openapi-fields.test.ts`；既有列表/可见性/预览/队列/触发相关测试（`run-visibility.test.ts`、`run-intent-preview.test.ts`、`run-queue.test.ts`、`trigger-task-execution.test.ts`、`predefined-task.test.ts`）保持回归通过。2026-12-29 T2/T3 实跑：13 条过滤用例通过，全量 `636 pass / 1 skip / 0 fail`。

## 6 覆盖边界

- 不覆盖 UI 的搜索框/时间控件/URL 状态与发起方展示，由 `agent-flow-ui` 的 `SCN-0039` 与 `CMP-instances`/`CMP-run-data` 覆盖。
- 不覆盖完整 `intentMarkdown` 返回、Markdown 语义解析、分词/相关性排序或全文搜索索引；本次不新增 `pg_trgm`/表达式索引或迁移（`REQ-0105-OQ4`）。
- 不覆盖按发起方过滤（本次只返回字段，`REQ-0105-OQ2`）或按真正执行开始/结束时间过滤（`REQ-0105-OQ1`）。
- 不覆盖触发器手动「立即执行」的来源区分与触发器/预定义任务名称冻结快照：现状按 `manual` 展示且名称为当前名称（已知限制，不伪造）。
- 不覆盖历史数据回填、写入路径改造、运行状态机/调度/执行面语义变化。
