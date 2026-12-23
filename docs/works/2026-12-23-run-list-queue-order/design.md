---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-run-list-queue-order
level: P2
---

# P2 影响规格：运行列表工作区过滤与队列顺序

## 1 业务能力与范围

为运行队列页提供**当前工作区的真实执行顺序**：给定 `clientId` 与 `workspacePath`，只取该工作区的 `running` 与 `queued` 运行；`running` 在最前，`queued` 按运行编排的实际选择顺序排列；列表中的任意目标可用现有取消接口终止。

不改调度、取消、状态机或数据结构；本工序只扩展 `API-44` 查询能力并交接 UI。外部 UI 需要把队列页从只列 `queued` 改为 `running + queued`，并使用 `sort=queue`；其 `REQ-0045` / `SCN-0031` 的“不展示队列顺序/位置”约束由 UI 侧同步修订。

## 2 契约 diff

`GET /api/v1/runs`（`API-44`）新增可选参数：

| 参数 | 类型/取值 | 语义 | 错误 |
|---|---|---|---|
| `clientId` | string，1–64 个非空白字符 | `workflow_run.client_id = $n` | `400 validation_error`，`details.field=clientId` |
| `workspacePath` | string，绝对路径，≤1024 | 与启动时 `ensureAbsolutePath` 相同规则规范化后精确匹配 `workflow_run.workspace_path` | `400 validation_error`，`details.field=workspacePath` |
| `sort` | `created`（默认）/ `queue` | `created` 保持 `created_at desc, id desc`；`queue` 返回当前工作区真实执行顺序 | `400 validation_error`，`details.field=sort` |

组合规则：

- `clientId`、`workspacePath` 可单独或同时使用；与其他过滤条件（`workflowId`、可重复 `state`、`hidden`）按 **AND** 叠加。
- `sort=queue` 必须同时提供 `clientId` 与 `workspacePath`；`state` 必须非空，且只允许 `running`、`queued`；不满足返回 `400`。
- `sort=queue` 顺序：`running` 在前；`queued` 按 `answered_at`（升序）→ `continuation_at`（降序）→ `queued_at`（升序）→ id；与 `CMP-run-orchestrator` 的 `chooseRun` 一致。
- 响应仍是既有 `Page<RunSummary>`；不新增 `queuePosition`、`workspacePath` 字段。运行中目标是否编号、排队目标序号由 UI 按数组顺序（含 `offset`）展示。
- 无匹配返回 `200` 空页；不改变 `limit`/`offset`/`total` 语义。

## 3 修改点与波及面

| 组件 | 修改 | 保持不变 |
|---|---|---|
| `CMP-run-orchestrator` | `RunQuery`/`RunListQuery` 增加过滤与排序字段；`queries.list` 校验并透传；`store-run-read.listRuns` 增加 WHERE 和 ORDER BY | 状态机、选择器、取消、恢复、DTO 字段、表结构 |
| `CMP-http-gateway` | `routes/run.ts` 解析 `clientId`/`workspacePath`/`sort`；OpenAPI API-44 参数与说明；HTTP/run 规格 | 其他端点、错误码集合、响应形状 |
| 测试 | 新增 `TC-RUN-050`～`053`；HTTP/OpenAPI/全量回归 | 既有 `SCN-0312` 等测试语义 |

- 无新组件、无新依赖、无数据库迁移、无热路径改动。
- 不修改 UI/client 仓库；UI 端按 [`ui-handoff.md`](ui-handoff.md) 接入。

## 4 校验与实现细节

- `clientId` 使用 kernel `ensureClientId`；`workspacePath` 复用 run 启动的 `ensureAbsolutePath`。服务层校验保证直接调用 `RunService.list` 也有一致结果。
- `sort` 由网关解析为 `created`/`queue`；非法值在网关返回 400。`sort=queue` 的组合条件在 run 服务校验（只有服务知道 `states`）。
- 列表 SQL 的 `ORDER BY` 按 `running` 先、随后 `answered_at`/`continuation_at`/`queued_at`/`id`；过滤参数全部参数化。`clientId`/`workspacePath` 与 `hidden` 共同参与 count 和 rows。
- 取消不变：排序列表中的 queued/running 目标调用现有 `POST /runs/{id}/cancel`；取消只影响目标。

## 5 场景与测试计划

- 新场景 `SCN-0316`，3 正 1 反：
  - `TC-RUN-050`：client/workspace 组合、单条件、尾斜杠、隔离；
  - `TC-RUN-051`：running 最前；queued 按答复/延续/FIFO 排序；
  - `TC-RUN-052`：从排序列表取消 queued 与 running，目标隔离、剩余顺序与自动推进；
  - `TC-RUN-053`：非法 clientId/路径/sort 与 `sort=queue` 组合 400。
- 测试落点：`tests/components/http-gateway/run-queue.test.ts`。
- 回归：`bun run check`、`bun run quality:report`、`docs:check`、dev `/healthz` 与 `/openapi.yaml`。
- UI 交接：`REQ-0045`/`SCN-0031` 需从 queued-only 改为 running+queued、真实顺序；取消继续使用现有接口。

## 6 兼容与回滚

- 全部为可选参数与兜底默认排序；旧客户端/旧 UI 不传新参数时行为不变。`RunSummary`/`RunDetail` 不变。
- `sort=queue` 是读路径扩展，出错时快速返回 400，不影响运行写入或其他端点。
- 回滚应用代码即可停用新参数；无需回迁数据。UI 回滚到只列 queued 的版本不影响调度，但看不到 running 行与真实顺序。

## 7 确认记录

2026-12-23 用户确认：排序列表使用真实执行顺序、范围 running+queued、排序列表中的目标可取消、API 采用 `clientId`/`workspacePath`/`sort=queue` 且不新增 DTO/端点/迁移。设计按 P2 落盘后实现。
