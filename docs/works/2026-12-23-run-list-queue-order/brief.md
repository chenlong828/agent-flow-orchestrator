---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-run-list-queue-order
level: P2
---

# 工序：运行列表按工作区过滤与运行队列顺序

## 1 需求与背景

上游：`agent-flow-ui` 的需求 `REQ-0045`、场景 `SCN-0031` 与工序 [`2026-12-23-workspace-run-queue`](../../../../agent-flow-ui/docs/works/2026-12-23-workspace-run-queue/proposal.md)。UI 要新增当前工作区运行队列页，并明确需要**按真实执行顺序展示排序列表**和**取消目标运行**。

当前 `GET /api/v1/runs` 无法按 `clientId`/`workspacePath` 精确限定工作区，也没有真实队列顺序；`RunSummary` 不含 `workspacePath`，UI 不应逐条查详情过滤。后端需求见 [`REQ-0014`](../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md)。

用户 2026-12-23 确认：真实执行顺序（已答复 → 当前运行延续 → FIFO）；列表范围是当前工作区 `running + queued`；排序列表中的目标可以取消。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| `API-44` 增加 `clientId`、`workspacePath` 过滤及 `sort=queue` | 新增端点、DTO 字段或数据库迁移 |
| 列表按 running 在前、queued 按真实选择顺序返回 | 返回独立队列位置字段、预计等待时间或手动调序 |
| UI 侧按排序列表展示 running+queued 并用现有取消接口终止 | 改 UI、client 或执行面协议；改调度/取消语义 |
| 后端测试、OpenAPI、规格、场景与 UI 交接 | 改 UI 仓库的 `REQ-0045`/`SCN-0031` 文档 |

## 3 定级与门禁

**P2**：兼容性公共读接口扩展；涉及 run-orchestrator 与 http-gateway 两组件，不新增组件、端点、核心 schema 或迁移，不改热路径派发。用户 2026-12-23 确认了排序口径、列表范围和取消要求；API 形状在确认记录中冻结。

## 4 验收标准

1. `GET /api/v1/runs?state=running&state=queued&clientId=<id>&workspacePath=<path>&sort=queue` 只返回目标工作区；running 在最前，随后 queued 按答复、延续、FIFO 排列。
2. `clientId`、`workspacePath` 可单独或组合使用，并与 `workflowId`/`state`/`hidden`/分页按 AND 叠加；路径尾斜杠等价；无匹配返回空页。
3. 默认排序与既有行为不变；`sort=queue` 不满足组合条件、非法 clientId/路径/sort 返回 `400 validation_error` 且字段明确。
4. 取消沿用 `POST /runs/{id}/cancel`，排序列表中的 queued/running 目标均可取消且不影响其他运行；不新增排序位置字段。
5. `TC-RUN-050`～`TC-RUN-053` 3 正 1 反通过；`bun run check`、`quality:report`、`docs:check` 通过；OpenAPI 与 HTTP/run 规格同步。
6. 产出 UI 交接，明确 UI 侧需从 queued-only 改为 running+queued、按返回顺序展示并取消，且需同步修订其 `REQ-0045`/`SCN-0031`。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-RLQ-01` | design | global | API-44 过滤/排序契约、校验与测试计划 | 完成（用户 2026-12-23 确认） |
| `T-RLQ-02` | change | `CMP-run-orchestrator`、`CMP-http-gateway` | 查询类型/SQL、路由、OpenAPI、规格 | 完成 |
| `T-RLQ-03` | verify | global | `TC-RUN-050`～`053`、回归、文档与 UI 交接 | 完成 |
| `T-RLQ-04` | review | global | P2 检查、结果、UI 交接收口 | 完成（见 [`review.md`](review.md)） |

## 6 装载清单

- 需求：[`REQ-0014`](../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md)
- 设计：[`design.md`](design.md)
- UI 交接：[`ui-handoff.md`](ui-handoff.md)
- 相关运行队列语义：[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)、[`SCN-0312`](../../design/scenarios/workflow-orchestration/workflow-execution/workspace-run-queue-and-human-wait-scheduling/scenario.md)
- 现规格：[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)
- 测试：[`tests/components/http-gateway/run-queue.test.ts`](../../../tests/components/http-gateway/run-queue.test.ts)

## 7 当前验证

- `bun run check`（2026-12-23）：543 pass / 1 skip / 0 fail，64 个文件，5548 expect；`docs:check` 通过（本工序提交树 26 个场景）。
- `bun run quality:report`（2026-12-23）：违规 0 条、工具健康 8/8。
- dev 环境：`/healthz` 200（database=up）；`/openapi.yaml` 已包含 `clientId`/`workspacePath`/`sort`；非法 `sort=queue` 请求返回 400。
- UI 交接：[`ui-handoff.md`](ui-handoff.md)。

## 8 确认记录

2026-12-23 用户确认：① 排序列表使用真实执行顺序，不使用创建时间；② 列表包含当前工作区 `running + queued`，running 在前；③ 取消沿用现有接口；④ 不新增 DTO 字段、端点或迁移；⑤ `API-44` 采用 `clientId` + `workspacePath` + `sort=queue` 设计。UI 侧 `REQ-0045` / `SCN-0031` 的“不展示队列顺序”需要由 UI 项目同步修订。
