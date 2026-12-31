---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-31
flow: FLOW-RUN-007
scenario: SCN-0317
domain: 工作流编排
valueStream: 工作流运行
title: 节点 Subagent 执行观测代理
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-observability-client
    path: src/components/observability-client/adapter.ts
    symbol: createObservabilityClient
docs:
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3.3.1 节点子代理观测（只读）
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.9 运行编排 DTO
  - path: docs/design/components/http-gateway/spec.md
    heading: 3.3 错误体
  - path: docs/design/components/observability-client/spec.md
    heading: 3 公共契约
  - path: docs/design/components/kernel/spec.md
    heading: 3.12 client 子代理观测端口
tests:
  - role: R1
    id: TC-RUN-059
  - role: R2
    id: TC-RUN-060
  - role: R3
    id: TC-RUN-061
  - role: N1
    id: TC-RUN-062
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: listRunNodeSubagents
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: getRunNodeSubagent
    kind: openapi-operation
---

# 节点 Subagent 执行观测代理

## 1 场景与价值

编排侧把执行节点当前 visit 的 Subagent 执行观测能力经产品 API 暴露给调用方（UI 节点弹层「子代理」页签）：按 `runId + nodeId (+visit)` 找到根 session，计算 visit 时间窗，代理 client `O-13`/`O-14`，返回活跃/已结束/递归后代列表与所选子代理的详情和归一事件分页。

结果：运维与研发可以在节点弹层查看当前轮次下的活跃与已结束 subagent（含成功/失败/取消/中断/未知及嵌套路径），同时不暴露 `sessionId`/`attemptId`/`childId`/DSH 路径等内部标识；无 session、未派发、旧 client 与 client 观测面异常均有明确空态或错误语义，不破坏既有主 session 观测 `API-50`–`API-53`。

前置：run 已创建且节点在图快照中；查询只读，不改变 run/node/task 状态，不写数据库或 `FileStore`。

## 2 入口

- HTTP 读：`GET /api/v1/runs/{id}/nodes/{nodeId}/subagents`（`API-88`，`listRunNodeSubagents`）查询节点 visit 的子代理列表。
- HTTP 读：`GET /api/v1/runs/{id}/nodes/{nodeId}/subagents/{subagentRef}`（`API-89`，`getRunNodeSubagent`）查询单个子代理摘要、输出/错误/用量与事件分页。
- 领域：`CMP-run-orchestrator.listNodeSubagents` / `getNodeSubagent` 经 `ClientSessionObservability` 端口调用 client `O-13`/`O-14`。
- 前提：`run_node.session_id`（或 `task_id` 经 client `O-02` 反查）给出根 sessionId；`run_node.created_at`/`finished_at`/下一 visit `created_at` 给出 visit 窗口；client 已 poll 并声明 `subagent-observability` 能力。

## 3 运行序

流程定义：`FLOW-RUN-007`。

1. 调用方请求 `API-88`/`API-89`：路由校验 `id`（UUID）、`nodeId` 形状、`visit`（正整数，缺省该节点最大轮次）、`limit`（1..200，缺省 100）、`cursor`（`API-88` 非空且 ≤128 字符的不透明游标，`API-89` 非负整数字符串）、`subagentRef`（`^sa_[A-Za-z0-9_-]{22}$`）；非法返回 400 `validation_error` 并在 `details.field` 指明字段；非 GET 走 404 `not_found`。
2. 服务加载 run：不存在返回 404 `run_not_found`。按 `visit` 查 `run_node`：显式 `visit` 无行返回 404 `not_found`；缺省无行时节点不在图快照返回 404 `not_found`，节点在图但从未派发时 `API-88` 返回 200 空态（`visit:null`、`sessionLinked:false`、`items:[]`、`truncated:false`、无 `nextCursor`），`API-89` 返回 404 `session_not_linked`。
3. 解析根 sessionId：优先 `run_node.session_id`；为空且有 `task_id` 时经 client `O-02` 反查（不暴露 attempt）；仍为空时 `API-88` 返回 200 空态（`visit` 为行轮次、`sessionLinked:false`、`items:[]`、`truncated:false`），`API-89` 返回 404 `session_not_linked`。无 session 空态不调用 client 新端点、不做能力门禁。
4. 有根 session 时能力门禁：读取 `scheduler.presence([clientId])`；未 poll/无 `lastPollAt` 返回 409 `client_unsupported`（`details.capability="subagent-observability"`、`reason="client_not_seen"`）；已 poll 但未声明能力返回 `reason="capability_missing"`；旧 client 不调用新端点、不阻塞主 session 与 run 轮询。
5. 计算 visit 窗口：`since = run_node.created_at`（历史行缺值回退 `dispatched_at`）；`until = run_node.finished_at`（非空时），否则取同节点更大 visit 行的最小 `created_at`，否则不带 `createdBefore`；转为 ISO-8601 UTC 作为 client `createdAfter`/`createdBefore`。同 visit 多次 attempt/确认续跑沿用行 `created_at`，新 visit 隔离复用根 session 的前序子代理。
6. 调用 client：`API-88` 调 `O-13`（`GET /sessions/{sessionId}/subagents`），`API-89` 调 `O-14`（`GET /sessions/{sessionId}/subagents/{subagentRef}`），透传 `createdAfter`/`createdBefore`/`cursor`/`limit`；适配器按白名单映射响应并递归剥离 `tool.input` 等结构内的 `sessionId`/`attemptId`/`childId`/`rootSessionId` 键，缺/错字段映射为 502 `client_observability_invalid`。
7. 产品映射：显式白名单 `RunSubagent`/`RunSubagentList`/`RunSubagentDetail`/`RunSubagentEvent`（字段严格按 [`subagent-observability-v1`](../../../../../../../docs/design/contracts/subagent-observability-v1.md) §5.3），保留 client 递归发现顺序与 `nextCursor`/`truncated`，不重排/不分组；`fetchedAt = clock.now().toISOString()`；响应不出现 `sessionId`/`attemptId`/`childId`/cwd/路径。
8. `API-89` 返回 `subagent/output/error/usage/eventCount/eventsTruncated/events:{items,nextCursor?}/fetchedAt`；事件 `seq` 连续递增，白名单外字段丢弃，`tool` 仅 `name/status/input/output`、`data` 仅 `turn/step`、`usage` 仅四个 token 字段、`error` 仅 `code/message/truncated/originalBytes`。

失败路径：

- run 不存在 → 404 `run_not_found`；节点不在图快照/显式 visit 无行 → 404 `not_found`；参数非法 → 400 `validation_error`。
- 节点在图但未派发/无行 → `API-88` 200 空态；`API-89` 404 `session_not_linked`；行存在但 session 未关联 → 同上语义。
- 旧 client（未 poll/未声明 `subagent-observability`）→ 409 `client_unsupported`，不调用新端点；无 session 不门禁。
- client 4xx 透传状态与 `error.code`：`404 subagent_not_found`、`410 observation_gone`、`410 subagent_gone`（`details.reason` 只留 `reason`）、`422 subagent_unreadable`（`details` 只留 `scope`/`reason`）；client 401 → 502 `client_observability_unauthorized`；client 5xx/超时/不可达 → 504 `client_observability_unavailable`；非法 JSON/缺字段 → 502 `client_observability_invalid`。
- 按 Harness 代理（`REQ-0114`，2026-12-31）：该 Harness 配置代理时，`API-88`/`API-89` 对 client `O-13`/`O-14` 的出站请求经对应 SOCKS5/HTTP 代理；未配置直连；代理失败（不可达/认证失败/CONNECT 拒绝/非法响应）映射 504 `client_observability_unavailable` 且 `details.proxy={type,host,port,stage}`、消息脱敏、不静默回退直连；改配/清空/换协议后下一请求生效，多 Harness 不串用。
- 读接口只读：调用前后 run/node/task 状态与 `updated_at` 不变；不写数据库/`FileStore`；`API-50`–`API-53` 主 session 行为与断言不变。

## 4 不可变引用

- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3.3.1 节点子代理观测（只读）：`listNodeSubagents`/`getNodeSubagent`、visit 窗口、能力门禁、DTO 剥离与错误映射。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1 运行编排端点：`API-88`/`API-89` 路径/参数/空态/错误；§5.9 运行编排 DTO：`RunSubagent*`；§3.3 错误体：新增错误码。
- [`CMP-observability-client`](../../../../components/observability-client/spec.md) §3 公共契约：`ClientSessionObservability.listSubagents`/`getSubagent` 与 `O-13`/`O-14` 适配器行为；§3.3 按 Harness 代理与 `ClientObservabilityProxyError` 失败映射（`REQ-0114`）。
- [`CMP-kernel`](../../../../components/kernel/spec.md) §3.12 client 子代理观测端口：类型与端口扩展（无新增错误类）。
- 跨项目契约：[`subagent-observability-v1`](../../../../../../../docs/design/contracts/subagent-observability-v1.md) §2.2/§2.3/§3/§4/§5/§7.3。
- OpenAPI：`src/components/http-gateway/openapi.yaml` 的 `listRunNodeSubagents` / `getRunNodeSubagent`。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-RUN-059` | `API-88` 列表成功：活跃/已结束/嵌套后代按递归发现顺序返回；visit 窗口按 `created_at`/下一 visit/`finished_at` 计算并传 client；DTO 白名单剥离内部标识；未派发/无 session 返回 200 空态且不门禁、不调用新端点；图外节点/显式 visit 无行 404 |
| R2 | `TC-RUN-060` | `API-89` 详情/事件映射：`subagent/output/error/usage/eventCount/eventsTruncated/events`/`fetchedAt`；`tool.input` 等内部键递归剥离、`tool`/`data`/`usage`/`error` 白名单；client `404 subagent_not_found`/`410 observation_gone`/`410 subagent_gone`/`422 subagent_unreadable` 透传且 details 只留 `reason`/`scope` |
| R3 | `TC-RUN-061` | 旧 client 能力门禁：未 poll → 409 `client_unsupported`（`client_not_seen`）、未声明 → `capability_missing`，不调用新端点；无 session 不门禁；`API-50`–`API-53` 既有行为（session/事件/SSE/raw）回归不变 |
| N1 | `TC-RUN-062` | 路由参数校验（`nodeId`/`visit`/`limit`/`cursor`/`subagentRef`）→ 400 `validation_error`；非 GET/未知子路径 404；错误映射覆盖 `run_not_found`/`not_found`/`session_not_linked`/`client_unsupported`/4xx 透传/401/非法响应/不可达 |
| 补充 | `TC-RUN-063` | visit 窗口隔离：同根多 visit 用下一 visit `created_at` 或 `finished_at` 隔离、同 visit 多次 attempt 共用窗口、缺 `created_at` 回退 `dispatched_at`、开放上界不传 `createdBefore` |
| 补充 | `TC-RUN-064` | 适配器 `O-13`/`O-14`：URL/query/组件编码、响应形状校验与缺字段 invalid、`tool.input` 内部键剥离、`error`/`usage`/`data` 白名单、4xx 状态/码/安全 details、5xx/超时/401 映射 |
| 补充 | `TC-RUN-065` | OpenAPI：计数 95/96/70、`API-88`/`API-89` 路径/参数/响应/`x-api-id`/`x-component-method`、新 schema 描述与字段白名单 |
| 补充（按 Harness 代理） | `TC-PRX-003` / `TC-PRX-004` / `TC-PRX-008` | 经 SOCKS5/HTTP 代理访问子代理观测与其它观测面方法、未配置直连、`fetchImpl` 优先；代理失败映射 `ClientObservabilityProxyError`（504 + `details.proxy.stage`、脱敏、不静默回退）；Harness service/store → `clientProxy` → 适配器改配/换协议/清空/多 Harness 隔离全链路；`tests/components/observability-client/adapter-proxy.test.ts`、`harness-proxy-integration.test.ts` 与 `tests/components/http-gateway/run-observability.test.ts` |

测试落点：`tests/components/run/client-observability.test.ts`（059/060/061/063 与服务参数校验）、`tests/components/http-gateway/run-observability.test.ts`（路由与错误映射 062）、`tests/components/observability-client/adapter.test.ts`（适配器 064）、`tests/components/http-gateway/openapi.test.ts`（契约 065）。

## 6 覆盖边界

- 不覆盖 client 侧 `O-13`/`O-14` 的 DSH home 读取、状态判定与事件投影（由 `af-client` `SCN-0003` 验收，编排侧只校验/映射响应）。
- 不覆盖 UI 页签渲染、轮询与选择交互（由 `af-ui` `SCN-0036` 验收）。
- 不覆盖真实 client 端到端联调、真实 DSH 数据与性能预算（由 T8 联调验收；默认测试用 stub/fixture）。
- 不提供向 subagent 发送消息、中断、重试、终止、下载 raw 或缓存/持久化子代理数据的能力。
- 不改变 `O-01`–`O-12`、`API-50`–`API-53`、`executor-http-v3`、归档/清理与数据库 schema/迁移。
